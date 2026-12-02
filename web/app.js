const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'blocked', label: '阻塞' },
  { key: 'failed', label: '失败' },
  { key: 'done', label: '已完成' }
];
const ROLE_ORDER = ['analysis', 'development', 'testing', 'documentation', 'review'];
const PHASE_LABELS = {
  router: '任务决策', analysis: '任务分析', development: '代码开发', apply_patch: '应用补丁',
  testing: '测试设计', run_tests: '本地测试', documentation: '文档编写', write_docs: '文档写入', review: '代码审查'
};
const ROLE_LABELS = { router: 'JEV', analysis: '分析', development: '开发', testing: '测试', documentation: '文档', review: '审查' };
const STATUS_LABELS = { queued: '排队中', running: '执行中', blocked: '阻塞', failed: '失败', done: '已完成', open: '进行中', waiting: '等待中' };
const CATEGORY_LABELS = { verified: '已验证', observation: '观察', decision: '决策', open_question: '待确认', retry_authorized: '重试授权', user_approval: '用户授权' };
const MODE_LABELS = { workspace_write: '自动 · 可写工作树', read_only: '自动 · 只读' };

const state = {
  tasks: [], counts: {}, total: 0, filter: 'all', q: '',
  selectedId: null, detail: null, detailError: null,
  expanded: new Set(), expandedFor: null,
  auto: localStorage.getItem('orchestrator-monitor-auto') !== 'off',
  lastSync: null, error: null, busy: false, loading: true, now: Date.now()
};

const $ = (selector, root = document) => root.querySelector(selector);
const filtersEl = $('#filters');
const listEl = $('#task-list');
const detailEl = $('#detail');
const searchEl = $('#search');
const totalEl = $('#task-total');
const syncEl = $('#sync-state');
const syncTextEl = $('#sync-text');
const autoEl = $('#auto-refresh');
const refreshEl = $('#refresh-now');

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ESC[ch]);
const fullTime = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const shortTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

function formatFull(value) { return value ? fullTime.format(new Date(value)) : '—'; }
function formatShort(value) { return value ? shortTime.format(new Date(value)) : '—'; }
function relative(value) {
  if (!value) return '—';
  const seconds = Math.max(0, Math.round((state.now - value) / 1000));
  if (seconds < 45) return '刚刚';
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} 小时前`;
  if (seconds < 604800) return `${Math.round(seconds / 86400)} 天前`;
  return formatShort(value);
}
function duration(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}
function statusLabel(status) { return STATUS_LABELS[status] ?? status ?? '—'; }
function phaseLabel(phase) { return PHASE_LABELS[phase] ?? (phase || '手动步骤'); }
function stepTitle(phase, description) {
  if (phase) return phaseLabel(phase);
  const text = String(description ?? '').trim();
  return text ? (text.length > 42 ? `${text.slice(0, 42)}…` : text) : '手动步骤';
}
function roleLabel(role) { return ROLE_LABELS[role] ?? (role || ''); }
function pill(status, extra = '') { return `<span class="pill is-${esc(status)} ${extra}">${esc(statusLabel(status))}</span>`; }
function roleBadge(role) {
  if (!role) return '';
  return `<span class="role-badge" title="${esc(roleLabel(role))}">${esc(role === 'router' ? 'JEV' : role)}</span>`;
}
function tokens(usage) {
  if (!usage || typeof usage !== 'object') return '';
  const value = usage.total_tokens ?? null;
  return Number.isFinite(value) ? `${value} tokens` : '';
}

function renderFilters() {
  filtersEl.innerHTML = FILTERS.map(filter => {
    const count = state.counts[filter.key] ?? 0;
    return `<button type="button" class="filter ${state.filter === filter.key ? 'is-active' : ''}" role="tab"
      aria-selected="${state.filter === filter.key}" data-filter="${filter.key}">
      ${filter.label}<span class="filter-count">${count}</span></button>`;
  }).join('');
  totalEl.textContent = String(state.counts.all ?? 0);
}

function progressDots(done, total) {
  if (!total) return '';
  if (total <= 8) {
    return `<span class="task-progress">${Array.from({ length: total }, (_, index) =>
      `<i class="${index < done ? 'on' : ''}"></i>`).join('')}<span>${done}/${total}</span></span>`;
  }
  return `<span class="task-progress"><span>${done}/${total} 步</span></span>`;
}

function taskItem(task) {
  const step = task.current_step;
  const hasStep = Boolean(step) && task.steps_total > 0;
  const phase = hasStep ? stepTitle(task.phase, step?.description) : '尚未开始';
  const local = step && step.kind === 'local';
  const routeLabel = !hasStep ? '等待 Worker 领取' : task.status === 'queued' ? '等待 JEV 决策' : local ? '本地环境' : '路由待记录';
  const route = task.provider || task.model
    ? `<div class="task-route mono"><span class="provider">${esc(task.provider ?? '—')}</span><span>/</span><span class="model">${esc(task.model ?? '—')}</span></div>`
    : `<div class="task-route mono"><span class="provider">${routeLabel}</span></div>`;
  const stepInfo = hasStep
    ? `<span class="task-step">${esc(phase)}</span>${roleBadge(task.role)}`
    : `<span class="task-step">等待 Worker 领取</span>`;
  return `<button type="button" role="listitem" class="task ${state.selectedId === task.id ? 'is-selected' : ''}" data-task="${esc(task.id)}"
    title="创建 ${esc(formatFull(task.created))} · 更新 ${esc(formatFull(task.updated))}">
    <div class="task-top">
      <span class="status-dot is-${esc(task.status)}"></span>
      <span class="task-title">${esc(task.title)}</span>
      <span class="task-age">${esc(relative(task.updated))}</span>
    </div>
    <div class="task-meta">${pill(task.status)}${stepInfo}${progressDots(task.steps_done, task.steps_total)}</div>
    ${route}
    <div class="task-foot">
      <span class="task-id">${esc(task.short_id)}…</span>
      <span class="task-created">创建 ${esc(formatShort(task.created))}</span>
    </div>
  </button>`;
}

function renderList() {
  const scroll = listEl.scrollTop;
  if (state.loading && !state.tasks.length) {
    listEl.innerHTML = '<div class="skeleton"><div class="bar"></div><div class="bar short"></div><div class="bar"></div><div class="bar short"></div></div>';
    return;
  }
  if (!state.tasks.length) {
    const filtered = state.q || state.filter !== 'all';
    listEl.innerHTML = `<div class="list-empty">${filtered ? '没有匹配当前筛选的任务。' : '暂无任务。<br>提交任务后会自动出现在这里。'}</div>`;
    return;
  }
  listEl.innerHTML = state.tasks.map(taskItem).join('');
  listEl.scrollTop = scroll;
}

function emptyDetail() {
  return `<div class="detail-inner"><div class="empty">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h9L20 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5Z"/><path d="M14 4v6h6M8 13h8M8 16.5h5"/></svg>
    <strong>选择一个任务</strong>
    <p>查看从 JEV 决策、模型路由、Worker 执行到结果回传的完整生命周期。左侧列表每 3 秒自动更新。</p>
  </div></div>`;
}

function headHtml(d) {
  const task = d.task;
  const mode = task.mode ? MODE_LABELS[task.mode] : '手动工作流';
  return `<section class="detail-head">
    <div class="title-row">
      <h1>${esc(task.title)}</h1>
      ${pill(task.status)}
    </div>
    <div class="id-row">
      <code>${esc(task.id)}</code>
      <button type="button" class="copy-button" data-copy="${esc(task.id)}">复制任务号</button>
    </div>
    <div class="meta-grid">
      <div class="meta"><dt>当前阶段</dt><dd>${esc(task.phase ? phaseLabel(task.phase) : task.current_step?.description || '—')}${task.role ? ` · <span class="mono">${esc(task.role === 'router' ? 'JEV' : task.role)}</span>` : ''}</dd></div>
      <div class="meta"><dt>供应商 / 模型</dt><dd class="mono">${esc(task.provider ?? '—')} / ${esc(task.model ?? '—')}</dd></div>
      <div class="meta"><dt>模式</dt><dd>${esc(mode)}</dd></div>
      <div class="meta"><dt>进度</dt><dd>${task.steps_done}/${task.steps_total} 步 · ${d.stats.calls} 次调用${d.stats.retries ? ` · ${d.stats.retries} 次重试` : ''}</dd></div>
      <div class="meta"><dt>创建时间</dt><dd class="mono">${esc(formatFull(task.created))}</dd></div>
      <div class="meta"><dt>最后更新</dt><dd class="mono">${esc(formatFull(task.updated))}</dd></div>
    </div>
  </section>`;
}

function goalHtml(d) {
  const task = d.task;
  const lists = [];
  if (task.constraints?.length) {
    lists.push(`<div><h3>约束</h3><ul>${task.constraints.map(item => `<li>${esc(item)}</li>`).join('')}</ul></div>`);
  }
  if (task.acceptance_criteria?.length) {
    lists.push(`<div><h3>验收条件</h3><ul>${task.acceptance_criteria.map(item => `<li>${esc(item)}</li>`).join('')}</ul></div>`);
  }
  return `<section class="panel goal">
    <p>${esc(task.goal)}</p>
    ${lists.length ? `<div class="goal-lists">${lists.join('')}</div>` : ''}
  </section>`;
}

function blockerHtml(blocker) {
  if (!blocker) return '';
  const soft = blocker.code === 'configuration_required' || blocker.code === 'runner_required' || blocker.code === 'worktree_changed';
  const issues = blocker.issues?.length
    ? `<ul class="issue-list">${blocker.issues.map(issue => `<li><code>${esc(issue.field || issue.path)}</code> ${esc(issue.message)}</li>`).join('')}</ul>`
    : '';
  return `<div class="banner ${soft ? 'banner-soft' : ''}">
    <svg class="banner-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 8v5M12 16.5v.5"/><path d="M10.3 4.3 3.6 16a2 2 0 0 0 1.7 3h13.4a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z"/></svg>
    <div>
      <h3>任务阻塞 <code>${esc(blocker.code)}</code></h3>
      <p>${esc(blocker.message)}</p>
      ${issues}
      ${blocker.command ? `<p>处理命令：<code>${esc(blocker.command)}</code></p>` : ''}
      ${blocker.call_id ? `<p>调用 <code>${esc(blocker.call_id)}</code> 状态未知，需要用户明确授权 <code>RETRY ${esc(blocker.call_id)}</code> 后才可重试。</p>` : ''}
    </div>
  </div>`;
}

function scoreRows(scores) {
  const names = [...ROLE_ORDER.filter(role => Object.hasOwn(scores, role)), ...Object.keys(scores).filter(role => !ROLE_ORDER.includes(role))];
  return names.map(role => {
    const value = Math.max(0, Math.min(1, Number(scores[role]) || 0));
    return `<div class="score">
      <span class="score-name" title="${esc(role)}">${esc(ROLE_LABELS[role] ?? role)}</span>
      <progress class="score-track ${value >= 0.7 ? 'is-selected' : ''}" max="100" value="${Math.round(value * 100)}" aria-label="${esc(role)} ${value.toFixed(2)}"></progress>
      <span class="score-value">${value.toFixed(2)}</span>
    </div>`;
  }).join('');
}

function jevHtml(d) {
  const jev = d.jev;
  const automatic = jev.mode === 'automatic';
  const decision = jev.decision;
  const router = jev.router;
  const bindings = jev.bindings ? Object.entries(jev.bindings).sort((a, b) =>
    (ROLE_ORDER.indexOf(a[0]) + 1 || 99) - (ROLE_ORDER.indexOf(b[0]) + 1 || 99)) : [];
  const bindingTable = bindings.length ? `<table class="route-table">
      <thead><tr><th>角色</th><th>供应商</th><th>模型</th></tr></thead>
      <tbody>${bindings.map(([role, binding]) => `<tr>
        <td>${esc(roleLabel(role))}</td>
        <td class="mono">${esc(binding.provider)}</td>
        <td class="mono">${esc(binding.model)}</td>
      </tr>`).join('')}</tbody>
    </table>` : `<p class="hint">${automatic ? '尚未固定角色绑定。' : '该任务没有固定模型路由，步骤由 Codex 直接执行。'}</p>`;

  let left = '';
  if (automatic) {
    if (decision) {
      const selected = decision.selected ?? [];
      left = `<div class="section-label">角色置信度（JEV noul）</div>
        <div class="scores">${scoreRows(decision.scores ?? {})}</div>
        <div class="section-label is-spaced">选择结果</div>
        <div class="chips">${ROLE_ORDER.concat(selected.filter(role => !ROLE_ORDER.includes(role))).map(role =>
          `<span class="chip ${selected.includes(role) ? 'is-on' : ''}" title="${esc(role)}"><span class="dot"></span>${esc(ROLE_LABELS[role] ?? role)}</span>`).join('')}</div>
        ${decision.adjustments?.length ? `<div class="diag diag-soft is-spaced"><span class="diag-code">调整</span>${decision.adjustments.map(esc).join('；')}</div>` : ''}`;
    } else if (router && router.status === 'running') {
      left = `<p class="hint">JEV 正在评估任务并选择角色…</p>`;
    } else if (router && router.status === 'unknown') {
      left = `<p class="hint">JEV 调用状态未知，尚未产生决策记录。</p>
        <div class="diag"><span class="diag-code">${esc(router.diagnostic?.code ?? 'unknown')}</span>${esc(router.diagnostic?.message ?? '需要重新授权或修复路由配置。')}</div>`;
    } else {
      const blockerCode = d.blocker?.code;
      const reason = blockerCode === 'configuration_required'
        ? '提交时配置检查未通过，任务在派发前已经阻塞，JEV 还没有被调用。补齐配置后用 resolve_task 恢复任务。'
        : blockerCode === 'worktree_changed'
          ? '源工作树的分支或提交已变化，任务尚未派发到 JEV。'
          : d.task.status === 'queued'
            ? '任务在队列中等待 Worker 领取。提交任务只会入队，JEV 在 Worker 开始处理时才调用。'
            : d.task.status === 'blocked' || d.task.status === 'failed'
              ? '任务没有进入 JEV 决策阶段。'
              : '尚未产生决策记录。';
      left = `<p class="hint">${esc(reason)}</p>`;
    }
  } else {
    left = `<p class="hint">本任务通过手动工作流创建，没有调用 JEV 决策层。角色与模型由提交时固定的指派决定。</p>`;
  }

  const routerLine = router ? `<div class="call-meta is-spaced">
      <span>JEV 调用 ${esc(statusLabel(router.status))}</span><span>${esc(router.provider)} / ${esc(router.model)}</span>
      <span>${esc(formatFull(router.started))}</span><span>${esc(duration(router.elapsed_ms))}</span>
      ${tokens(router.usage) ? `<span>${esc(tokens(router.usage))}</span>` : ''}
    </div>
    ${router.diagnostic ? `<div class="diag"><span class="diag-code">${esc(router.diagnostic.code)}</span>${esc(router.diagnostic.message)}</div>` : ''}` : '';

  return `<section class="panel">
    <div class="panel-head"><h2>JEV 决策与模型路由</h2><span class="spacer"></span>
      <span class="tag">${automatic ? '自动工作流' : '手动工作流'}</span>
      ${automatic && !router ? '<span class="tag">JEV 未调用</span>' : ''}
      ${router ? `<span class="tag">${esc(router.model)}</span>` : ''}
    </div>
    <div class="panel-body">
      <div class="jev-grid ${bindings.length ? '' : 'is-single'}">
        <div>${left}</div>
        <div><div class="section-label">最终模型路由</div>${bindingTable}</div>
      </div>
      ${routerLine}
      <div class="note">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.5"/></svg>
        <span>${automatic
          ? 'JEV 当前版本只输出角色置信度与角色选择；任务类型、复杂度分级和选择理由没有写入本地数据，页面按实际记录展示，不做推断。最终供应商与模型来自本机 config.json 的角色绑定。'
          : '本任务走手动工作流，没有 JEV 决策记录；阶段由 Codex 通过 MCP 调用推进，模型调用只在手动委派时发生。'}</span>
      </div>
    </div>
  </section>`;
}

function callHtml(call) {
  const diag = call.diagnostic
    ? `<div class="diag"><span class="diag-code">${esc(call.diagnostic.code)}${call.diagnostic.http_status ? ` · HTTP ${call.diagnostic.http_status}` : ''}</span>${esc(call.diagnostic.message)}</div>`
    : '';
  const result = call.result
    ? `<details><summary>执行结果摘要</summary><pre class="block">${esc(call.result)}</pre></details>`
    : '';
  return `<div class="call">
    <div class="call-head">${pill(call.status)}<span class="call-role">${esc(roleLabel(call.role) === call.role ? call.role : `${roleLabel(call.role)} · ${call.role}`)}</span>
      <span class="tag">第 ${call.attempt_no} 次</span>
      <span class="call-model">${esc(call.provider)} / ${esc(call.model)}</span></div>
    <div class="call-meta"><span>${esc(formatFull(call.started))}</span><span>${esc(duration(call.elapsed_ms))}</span>${tokens(call.usage) ? `<span>${esc(tokens(call.usage))}</span>` : ''}${call.retry_of_call_id ? '<span>重试调用</span>' : ''}</div>
    ${diag}${result}
  </div>`;
}

function eventHtml(event) {
  const execution = event.execution;
  const exec = execution
    ? `<div class="exec"><code>${esc(execution.command)}</code><span class="exit ${execution.exit_code === 0 ? 'is-ok' : 'is-bad'}">退出码 ${esc(execution.exit_code)}</span></div>`
    : '';
  const evidence = event.evidence?.length
    ? `<details><summary>证据 / 输出</summary><pre class="block small">${esc(event.evidence.join('\n'))}</pre></details>`
    : '';
  return `<div class="event">
    <div class="event-head"><span class="event-cat is-${esc(event.category)}">${esc(CATEGORY_LABELS[event.category] ?? event.category)}</span><span>${esc(event.summary)}</span></div>
    <div class="event-meta">${esc(formatFull(event.created))}</div>
    ${exec}${evidence}
  </div>`;
}

function nodeHtml(node) {
  const open = state.expanded.has(node.step_id) ? 'open' : '';
  const route = node.provider || node.model
    ? `${esc(node.provider ?? '—')} / ${esc(node.model ?? '—')}`
    : (node.kind === 'local' ? '本地环境' : '—');
  const times = [];
  times.push(`<span class="kv-inline"><strong>开始</strong>${esc(formatFull(node.started))}</span>`);
  times.push(`<span class="kv-inline"><strong>结束</strong>${esc(formatFull(node.ended))}</span>`);
  if (node.duration_ms !== null) times.push(`<span class="kv-inline"><strong>耗时</strong>${esc(duration(node.duration_ms))}</span>`);
  times.push(`<span class="kv-inline"><strong>调用</strong>${node.calls.length} 次</span>`);
  if (node.retries) times.push(`<span class="kv-inline"><strong>重试</strong>${node.retries} 次</span>`);
  const calls = node.calls.length ? node.calls.map(callHtml).join('') : '';
  const events = node.events.length ? node.events.map(eventHtml).join('') : '';
  const empty = !calls && !events
    ? `<p class="node-empty">${node.status === 'waiting' ? '该阶段尚未开始，没有执行记录。' : '该阶段没有记录调用或事件。'}</p>` : '';
  return `<div class="node is-${esc(node.status)}">
    <span class="node-dot"></span>
    <details class="node-card" data-step="${esc(node.step_id)}" ${open}>
      <summary class="node-head">
        <span class="node-index">${String(node.seq).padStart(2, '0')}</span>
        <span class="node-title"><span class="phase">${esc(stepTitle(node.phase, node.description))}</span>${roleBadge(node.role)}</span>
        <span class="node-model">${route}</span>
        ${pill(node.status)}
        <span class="chevron">›</span>
      </summary>
      <div class="node-body">
        <div class="node-time">${times.join('')}</div>
        <p class="node-desc">${esc(node.description)}</p>
        ${empty}${calls}${events}
      </div>
    </details>
  </div>`;
}

function timelineHtml(d) {
  const done = d.lifecycle.filter(node => node.status === 'done').length;
  return `<section class="panel">
    <div class="panel-head"><h2>生命周期</h2><span class="spacer"></span>
      <span class="tag">已完成 ${done} / ${d.lifecycle.length} 步</span>
      <span class="tag">${d.stats.calls} 次调用</span>
      ${d.stats.retries ? `<span class="tag">${d.stats.retries} 次重试</span>` : ''}
    </div>
    <div class="panel-body"><div class="timeline">${d.lifecycle.map(nodeHtml).join('')}</div></div>
  </section>`;
}

function workerHtml(d) {
  const worker = d.worker;
  const executions = d.events.filter(event => event.execution);
  const unknown = d.calls.filter(call => call.status === 'unknown');
  const retries = d.calls.filter(call => call.attempt_no > 1);
  let workerState;
  if (!worker.automatic) workerState = '手动模式 · 由 Codex 通过 MCP 推进';
  else if (worker.alive) workerState = `Worker 在线 · PID ${worker.owner}`;
  else if (worker.owner) workerState = `Worker 进程已退出 · PID ${worker.owner}`;
  else if (d.task.status === 'queued') workerState = '排队中 · 等待 Worker 领取';
  else if (d.task.status === 'blocked') workerState = '任务阻塞 · Worker 未在执行';
  else if (d.task.status === 'failed') workerState = '任务失败 · Worker 已停止';
  else if (d.task.status === 'done') workerState = '任务已完成';
  else workerState = '未在执行';
  const execBlocks = executions.map(event => {
    const execution = event.execution;
    return `<div class="call">
      <div class="call-head">${pill(execution.exit_code === 0 ? 'done' : 'failed')}
        <span class="call-role">${esc(execution.exit_code === 0 ? '本地验证通过' : '本地验证失败')}</span>
        <span class="call-model">${esc(formatFull(event.created))}</span></div>
      <div class="exec"><code>${esc(execution.command)}</code><span class="exit ${execution.exit_code === 0 ? 'is-ok' : 'is-bad'}">退出码 ${esc(execution.exit_code)}</span></div>
      ${event.evidence?.length ? `<details><summary>命令输出</summary><pre class="block small">${esc(event.evidence.join('\n'))}</pre></details>` : ''}
    </div>`;
  }).join('');
  const unknownBlocks = unknown.map(call => `<div class="unknown">
      <div><code>${esc(call.call_id)}</code> · ${esc(call.role)} · ${esc(call.provider)} / ${esc(call.model)}</div>
      <div>${esc(call.diagnostic?.message ?? '上游调用状态未知，可能已计费。')}${call.retryable ? ' 需要用户明确授权后重试。' : ' 该调用不可自动重试。'}</div>
    </div>`).join('');
  const retryBlocks = retries.map(call => `<div class="event"><div class="event-head"><span class="event-cat">重试</span><span>${esc(call.role)} 第 ${call.attempt_no} 次调用 · ${esc(call.provider)} / ${esc(call.model)}</span></div><div class="event-meta">${esc(formatFull(call.started))}</div></div>`).join('');
  return `<section class="panel">
    <div class="panel-head"><h2>Worker 与执行环境</h2><span class="spacer"></span>
      ${worker.automatic ? `<span class="tag">${worker.alive ? 'Worker 在线' : 'Worker 未运行'}</span>` : '<span class="tag">手动</span>'}
      ${worker.repairs ? `<span class="tag">已修复 ${worker.repairs} 次</span>` : ''}
    </div>
    <div class="panel-body">
      <div class="worker-grid">
        <div class="worker-item"><dt>执行进程</dt><dd>${esc(workerState)}</dd></div>
        <div class="worker-item"><dt>领取时间</dt><dd class="mono">${esc(formatFull(worker.claimed_at))}</dd></div>
        <div class="worker-item"><dt>隔离工作树</dt><dd class="mono" title="${esc(worker.checkout ?? '')}">${esc(worker.checkout ?? '未创建（直接使用源工作树）')}</dd></div>
        <div class="worker-item"><dt>源工作树</dt><dd class="mono" title="${esc(d.task.worktree?.root ?? '')}">${esc(d.task.worktree?.root ?? '—')}</dd></div>
        <div class="worker-item full"><dt>变更摘要</dt><dd>${worker.changes ? `<pre class="block small">${esc(worker.changes)}</pre>` : '<span class="hint">暂无 Git 变更记录。</span>'}</dd></div>
        <div class="worker-item full"><dt>本地执行记录</dt><dd>${execBlocks || '<span class="hint">尚未记录本地命令执行。</span>'}</dd></div>
        <div class="worker-item full"><dt>未知调用</dt><dd>${unknownBlocks ? `<div class="unknown-list">${unknownBlocks}</div>` : '<span class="hint">没有状态未知的调用。</span>'}</dd></div>
        ${retryBlocks ? `<div class="worker-item full"><dt>重试记录</dt><dd>${retryBlocks}</dd></div>` : ''}
      </div>
    </div>
  </section>`;
}

function eventsHtml(d) {
  if (!d.events.length) {
    return `<section class="panel"><div class="panel-head"><h2>事件记录</h2></div><div class="panel-body"><p class="hint">暂无事件记录。</p></div></section>`;
  }
  const stepLabel = stepId => {
    const node = d.lifecycle.find(item => item.step_id === stepId);
    return node ? node.label : '—';
  };
  return `<section class="panel">
    <div class="panel-head"><h2>事件记录</h2><span class="spacer"></span><span class="tag">${d.events.length} 条</span></div>
    <div class="panel-body"><div class="events-table">${d.events.map(event => `<div class="events-row">
      <span class="ev-time">${esc(formatShort(event.created))}</span>
      <span class="ev-summary"><span class="event-cat is-${esc(event.category)}">${esc(CATEGORY_LABELS[event.category] ?? event.category)}</span> ${esc(event.summary)}</span>
      <span class="ev-step">${esc(stepLabel(event.step_id))}</span>
    </div>`).join('')}</div></div>
  </section>`;
}

function renderDetail(resetScroll = false) {
  const scroll = detailEl.scrollTop;
  if (!state.selectedId) { detailEl.innerHTML = emptyDetail(); return; }
  if (state.detailError) {
    detailEl.innerHTML = `<div class="detail-inner"><div class="banner">
      <svg class="banner-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 8v5M12 16.5v.5"/><path d="M10.3 4.3 3.6 16a2 2 0 0 0 1.7 3h13.4a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z"/></svg>
      <div><h3>无法读取任务详情</h3><p>${esc(state.detailError.message)}</p></div>
    </div><button class="ghost-button" type="button" id="retry-detail">重试</button></div>`;
    $('#retry-detail')?.addEventListener('click', () => void loadDetail(state.selectedId));
    return;
  }
  const d = state.detail;
  if (!d) {
    detailEl.innerHTML = `<div class="detail-inner"><div class="skeleton"><div class="bar short"></div><div class="bar tall"></div><div class="bar"></div><div class="bar tall"></div></div></div>`;
    return;
  }
  detailEl.innerHTML = `<div class="detail-inner">
    ${headHtml(d)}${blockerHtml(d.blocker)}${goalHtml(d)}${jevHtml(d)}${timelineHtml(d)}${workerHtml(d)}${eventsHtml(d)}
  </div>`;
  detailEl.scrollTop = resetScroll ? 0 : scroll;
  attachDetailEvents();
  document.title = `${d.task.title} · AI Orchestrator`;
}

function attachDetailEvents() {
  detailEl.querySelectorAll('details.node-card').forEach(node => {
    node.addEventListener('toggle', () => {
      const id = node.dataset.step;
      if (!id) return;
      if (node.open) state.expanded.add(id); else state.expanded.delete(id);
    });
  });
  detailEl.querySelectorAll('[data-copy]').forEach(button => {
    button.addEventListener('click', async () => {
      const value = button.dataset.copy;
      try {
        await navigator.clipboard.writeText(value);
        const label = button.textContent;
        button.textContent = '已复制';
        setTimeout(() => { button.textContent = label; }, 1200);
      } catch { /* Clipboard can be unavailable in some contexts. */ }
    });
  });
}

function setDefaultExpanded(detail) {
  state.expandedFor = detail.task.id;
  state.expanded = new Set();
  const active = detail.lifecycle.find(node => node.status === 'running' || node.status === 'blocked');
  const node = active ?? (detail.lifecycle.length === 1 ? detail.lifecycle[0] : null);
  if (node) state.expanded.add(node.step_id);
}

async function api(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(path, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!response.ok) {
      let message = `请求失败（HTTP ${response.status}）`;
      try {
        const body = await response.json();
        if (body?.error?.message) message = body.error.message;
      } catch { /* keep the status message. */ }
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function loadDetail(id) {
  try {
    const detail = await api(`/api/tasks/${encodeURIComponent(id)}`);
    if (state.selectedId !== id) return;
    state.detail = detail;
    state.detailError = null;
    if (state.expandedFor !== id) setDefaultExpanded(detail);
    renderDetail();
  } catch (error) {
    if (state.selectedId !== id) return;
    state.detail = null;
    state.detailError = error;
    renderDetail();
  }
}

async function refresh(force = false) {
  state.now = Date.now();
  if (!state.auto && !force) { updateSync(); return; }
  if (state.busy) return;
  state.busy = true;
  try {
    const params = new URLSearchParams({ status: state.filter, q: state.q, limit: '100' });
    const data = await api(`/api/tasks?${params}`);
    state.tasks = data.tasks ?? [];
    state.counts = data.counts ?? {};
    state.total = data.total ?? 0;
    state.lastSync = Date.now();
    state.error = null;
    state.loading = false;
    renderFilters();
    renderList();
    if (state.selectedId) {
      try {
        const detail = await api(`/api/tasks/${encodeURIComponent(state.selectedId)}`);
        if (state.selectedId === detail.task.id) {
          state.detail = detail;
          state.detailError = null;
          if (state.expandedFor !== detail.task.id) setDefaultExpanded(detail);
          renderDetail();
        }
      } catch (error) {
        if (error.status === 404) {
          state.selectedId = null;
          state.detail = null;
          state.expandedFor = null;
          history.replaceState(null, '', location.pathname + location.search);
          renderList();
          renderDetail(true);
        } else {
          state.detailError = error;
          renderDetail();
        }
      }
    } else {
      renderDetail();
    }
  } catch (error) {
    state.error = error;
    state.loading = false;
    renderList();
  } finally {
    state.busy = false;
    updateSync();
  }
}

function updateSync() {
  state.now = Date.now();
  if (state.error) {
    syncEl.className = 'sync is-error';
    syncTextEl.textContent = '连接失败 · 重试中';
    return;
  }
  if (!state.auto) {
    syncEl.className = 'sync is-paused';
    syncTextEl.textContent = state.lastSync ? `已暂停 · ${relative(state.lastSync)}` : '自动刷新已暂停';
    return;
  }
  syncEl.className = 'sync is-live';
  syncTextEl.textContent = state.lastSync ? `已同步 · ${relative(state.lastSync)}` : '连接中…';
}

function applyHash() {
  const match = /^#\/task\/([^/]+)$/.exec(location.hash);
  const id = match ? decodeURIComponent(match[1]) : null;
  if (id === state.selectedId) return;
  state.selectedId = id;
  state.detail = null;
  state.detailError = null;
  state.expanded = new Set();
  state.expandedFor = null;
  renderList();
  renderDetail(true);
  if (id) void loadDetail(id);
  else { document.title = 'AI Orchestrator · 任务监控'; renderDetail(true); }
}

function selectTask(id) {
  if (state.selectedId === id) return;
  location.hash = `#/task/${encodeURIComponent(id)}`;
}

function bind() {
  filtersEl.addEventListener('click', event => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    state.filter = button.dataset.filter;
    renderFilters();
    void refresh(true);
  });
  let searchTimer;
  searchEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = searchEl.value.trim();
      void refresh(true);
    }, 250);
  });
  listEl.addEventListener('click', event => {
    const task = event.target.closest('[data-task]');
    if (task) selectTask(task.dataset.task);
  });
  autoEl.checked = state.auto;
  autoEl.addEventListener('change', () => {
    state.auto = autoEl.checked;
    localStorage.setItem('orchestrator-monitor-auto', state.auto ? 'on' : 'off');
    updateSync();
    if (state.auto) void refresh(true);
  });
  refreshEl.addEventListener('click', () => void refresh(true));
  window.addEventListener('hashchange', applyHash);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
}

function start() {
  bind();
  renderFilters();
  applyHash();
  void refresh(true);
  setInterval(() => void refresh(), 3000);
  setInterval(updateSync, 1000);
}

start();
