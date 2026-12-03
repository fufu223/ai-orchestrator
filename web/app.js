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
  tasks: [], counts: {}, filter: 'all', q: '',
  selectedId: null, detail: null, detailError: null,
  expanded: new Set(), expandedFor: null,
  route: 'health',
  health: null, healthError: null,
  auto: localStorage.getItem('orchestrator-monitor-auto') !== 'off',
  lastTasksSync: null, lastHealthSync: null, taskError: null, loading: true, now: Date.now()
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
const healthView = $('#health-view');
const tasksView = $('#tasks-view');
const settingsView = $('#settings-view');
const healthServiceEl = $('#health-service');
const healthCountsEl = $('#health-counts');
const healthExceptionsEl = $('#health-exceptions');
const settingsForm = $('#settings-form');
const settingsRolesEl = $('#settings-roles');
const settingsFeedbackEl = $('#settings-feedback');
const settingsDirtyEl = $('#settings-dirty');
const settingsSaveEl = $('#settings-save');
const settingsReloadEl = $('#settings-reload');
const providersListEl = $('#providers-list');
const providersFeedbackEl = $('#providers-feedback');
const providersReloadEl = $('#providers-reload');
const providerAddEl = $('#provider-add');
const providerDialog = $('#provider-dialog');
const providerForm = $('#provider-form');
const providerModelsEl = $('#provider-models');
const providerFeedbackEl = $('#provider-feedback');
const providerConflictEl = $('#provider-refresh-draft');
const themeEl = $('#theme');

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
  const focused = filtersEl.contains(document.activeElement) ? document.activeElement.dataset.filter : null;
  filtersEl.innerHTML = FILTERS.map(filter => {
    const count = state.counts[filter.key] ?? 0;
    return `<button type="button" class="filter ${state.filter === filter.key ? 'is-active' : ''}"
      aria-pressed="${state.filter === filter.key}" data-filter="${filter.key}">
      ${filter.label}<span class="filter-count">${count}</span></button>`;
  }).join('');
  totalEl.textContent = String(state.counts.all ?? 0);
  if (focused) $(`[data-filter="${focused}"]`, filtersEl)?.focus({ preventScroll: true });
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
  return `<div role="listitem"><a class="task ${state.selectedId === task.id ? 'is-selected' : ''}" href="${taskHref(task.id)}" ${state.selectedId === task.id ? 'aria-current="page"' : ''}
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
  </a></div>`;
}

function renderList() {
  const scroll = listEl.scrollTop;
  if (state.loading && !state.tasks.length) {
    listEl.innerHTML = '<div class="skeleton"><div class="bar"></div><div class="bar short"></div><div class="bar"></div><div class="bar short"></div></div>';
    return;
  }
  if (!state.tasks.length) {
    if (state.taskError) {
      listEl.innerHTML = `<div class="list-empty">无法读取任务列表。${esc(requestMessage(state.taskError))}</div>`;
      return;
    }
    const filtered = state.q || state.filter !== 'all';
    listEl.innerHTML = `<div class="list-empty">${filtered ? '没有匹配当前筛选的任务。' : '暂无任务。<br>提交任务后会自动出现在这里。'}</div>`;
    return;
  }
  const focusedHref = listEl.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
  listEl.innerHTML = state.tasks.map(taskItem).join('');
  if (focusedHref) [...listEl.querySelectorAll('a')].find(link => link.getAttribute('href') === focusedHref)?.focus({ preventScroll: true });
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

  return `<details class="panel secondary-disclosure" data-section="jev" ${state.expanded.has('section:jev') ? 'open' : ''}>
    <summary class="panel-head"><span class="chevron" aria-hidden="true">›</span><h2>JEV 决策与模型路由</h2><span class="spacer"></span>
      <span class="tag">${automatic ? '自动工作流' : '手动工作流'}</span>
      ${automatic && !router ? '<span class="tag">JEV 未调用</span>' : ''}
      ${router ? `<span class="tag">${esc(router.model)}</span>` : ''}
    </summary>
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
  </details>`;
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
  return `<details class="panel secondary-disclosure" data-section="worker" ${state.expanded.has('section:worker') ? 'open' : ''}>
    <summary class="panel-head"><span class="chevron" aria-hidden="true">›</span><h2>Worker 与执行环境</h2><span class="spacer"></span>
      ${worker.automatic ? `<span class="tag">${worker.alive ? 'Worker 在线' : 'Worker 未运行'}</span>` : '<span class="tag">手动</span>'}
      ${worker.repairs ? `<span class="tag">已修复 ${worker.repairs} 次</span>` : ''}
    </summary>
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
  </details>`;
}

function eventsHtml(d) {
  if (!d.events.length) {
    return `<details class="panel secondary-disclosure" data-section="events" ${state.expanded.has('section:events') ? 'open' : ''}><summary class="panel-head"><span class="chevron" aria-hidden="true">›</span><h2>事件记录</h2></summary><div class="panel-body"><p class="hint">暂无事件记录。</p></div></details>`;
  }
  const stepLabel = stepId => {
    const node = d.lifecycle.find(item => item.step_id === stepId);
    return node ? node.label : '—';
  };
  return `<details class="panel secondary-disclosure" data-section="events" ${state.expanded.has('section:events') ? 'open' : ''}>
    <summary class="panel-head"><span class="chevron" aria-hidden="true">›</span><h2>事件记录</h2><span class="spacer"></span><span class="tag">${d.events.length} 条</span></summary>
    <div class="panel-body"><div class="events-table">${d.events.map(event => `<div class="events-row">
      <span class="ev-time">${esc(formatShort(event.created))}</span>
      <span class="ev-summary"><span class="event-cat is-${esc(event.category)}">${esc(CATEGORY_LABELS[event.category] ?? event.category)}</span> ${esc(event.summary)}</span>
      <span class="ev-step">${esc(stepLabel(event.step_id))}</span>
    </div>`).join('')}</div></div>
  </details>`;
}

function renderDetail(resetScroll = false) {
  const scroll = detailEl.scrollTop;
  if (!state.selectedId) { detailEl.innerHTML = emptyDetail(); return; }
  const error = state.detailError;
  const warning = error ? `<div class="banner" role="status"><div><h3>${state.detail ? '任务详情刷新失败' : '无法读取任务详情'}</h3>
    <p>${esc(error.status === 404 ? '找不到该任务。' : requestMessage(error))}</p><button class="ghost-button" type="button" id="retry-detail">重试</button></div></div>` : '';
  const d = state.detail;
  if (!d) {
    detailEl.innerHTML = `<div class="detail-inner">${warning || '<div class="skeleton"><div class="bar short"></div><div class="bar tall"></div><div class="bar"></div><div class="bar tall"></div></div>'}</div>`;
    attachDetailEvents();
    if (resetScroll) detailEl.scrollTop = 0;
    return;
  }
  detailEl.innerHTML = `<div class="detail-inner">
    ${warning}${headHtml(d)}${blockerHtml(d.blocker)}${goalHtml(d)}${timelineHtml(d)}
    ${jevHtml(d)}${workerHtml(d)}${eventsHtml(d)}
  </div>`;
  detailEl.scrollTop = resetScroll ? 0 : scroll;
  attachDetailEvents();
  document.title = `${d.task.title} · AI Orchestrator`;
}

function attachDetailEvents() {
  $('#retry-detail')?.addEventListener('click', () => void loadDetail(state.selectedId));
  detailEl.querySelectorAll('details.node-card, details[data-section]').forEach(node => {
    node.addEventListener('toggle', () => {
      if (!node.isConnected) return;
      const id = node.dataset.step ?? `section:${node.dataset.section}`;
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

const settings = { data: null, draft: new Map(), busy: false, stale: false };
const suppliers = { data: null, busy: false, editor: null, probing: false };
const probeFeedbackEl = $('#provider-probe-feedback');
const providerPresets = {
  openai_chat: { label: 'OpenAI Chat Completions', url: 'https://api.openai.com/v1', path: '/chat/completions' },
  openai_responses: { label: 'OpenAI Responses', url: 'https://api.openai.com/v1', path: '/responses' },
  anthropic_messages: { label: 'Anthropic Messages', url: 'https://api.anthropic.com/v1', path: '/messages' },
  gemini: { label: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta', path: '/models/{model}:generateContent' }
};

function setProviderFeedback(element, message = '', kind = '') {
  element.className = `settings-feedback${kind ? ` is-${kind}` : ''}`;
  element.textContent = message;
}

function renderProviderControls() {
  const busy = suppliers.busy || settings.busy || suppliers.probing;
  providerAddEl.disabled = busy || !suppliers.data;
  providersReloadEl.disabled = busy;
  providersListEl.querySelectorAll('button').forEach(button => { button.disabled = busy; });
  $('#provider-fields').disabled = busy;
  $('#provider-save').disabled = busy || Boolean(suppliers.editor?.stale);
  $('#provider-cancel').disabled = busy;
  $('#provider-cancel-bottom').disabled = busy;
  providerConflictEl.hidden = !suppliers.editor?.stale;
  providerConflictEl.disabled = busy;
}

function renderProviders() {
  if (!suppliers.data) return;
  const list = suppliers.data.providers;
  providersListEl.innerHTML = list.length ? list.map((provider, index) => `
    <article class="provider-card">
      <div class="provider-card-head">
        <div><h3>${esc(provider.label)}</h3><code>${esc(provider.id)}</code></div>
        <button class="outline-link" type="button" data-edit-provider="${index}" aria-label="编辑 ${esc(provider.label)}">编辑</button>
      </div>
      <p class="provider-meta">${esc(providerPresets[provider.protocol]?.label ?? provider.protocol)} · ${provider.models.length} 个模型</p>
      <p class="provider-address mono">${esc(provider.base_url)}</p>
    </article>`).join('') : '<p class="overview-empty">还没有供应商。新增后，可在角色模型中选择对应模型。</p>';
  renderProviderControls();
}

async function loadProviders(reload = false) {
  if (suppliers.busy || (!reload && suppliers.data)) return;
  suppliers.busy = true;
  renderSettingsControls();
  setProviderFeedback(providersFeedbackEl, '正在读取供应商…');
  try {
    suppliers.data = await api('/api/settings/providers');
    renderProviders();
    setProviderFeedback(providersFeedbackEl);
  } catch (error) {
    setProviderFeedback(providersFeedbackEl, `无法读取供应商。${requestMessage(error)}`, 'error');
  } finally {
    suppliers.busy = false;
    renderSettingsControls();
  }
}

function updateProviderHints() {
  const protocol = $('#provider-protocol').value;
  const full = $('#provider-endpoint-mode').value === 'full';
  const preset = providerPresets[protocol];
  $('#provider-url-label').textContent = full ? '完整端点' : 'Base URL';
  $('#provider-base-url').placeholder = full ? `${preset.url}${preset.path}` : preset.url;
  $('#provider-url-hint').textContent = full ? '直接使用该地址，不追加路径。Gemini 可在路径中用 {model}。' : `自动追加 ${preset.path}`;
  const noAuth = $('#provider-auth').value === 'none';
  const useEnv = Boolean($('#provider-key-env').value.trim());
  $('#provider-env-field').hidden = noAuth;
  $('#provider-key-field').hidden = noAuth || useEnv;
  const keyField = $('#provider-api-key');
  keyField.disabled = noAuth || useEnv;
  $('#provider-key-hint').textContent = suppliers.editor?.original?.has_api_key
    ? '留空保留已保存的密钥。修改请求地址时请重新填写。'
    : '填写密钥，或使用上方的环境变量。';
}

function updateModelControls() {
  const count = providerModelsEl.children.length;
  $('#provider-model-add').disabled = count >= 50;
  providerModelsEl.querySelectorAll('[data-remove-model]').forEach(button => { button.disabled = count < 2; });
  providerModelsEl.querySelectorAll('[data-test-model]').forEach(button => {
    button.disabled = !$('[data-model-id]', button.closest('.provider-model-row')).value.trim();
  });
}

function addModelRow(model = {}, focus = false) {
  if (providerModelsEl.children.length >= 50) return;
  const row = document.createElement('div');
  row.className = 'provider-model-row';
  row.innerHTML = `
    <label class="field-label">模型别名 <input data-model-alias required maxlength="160" placeholder="例如 fast" autocomplete="off" value="${esc(model.alias)}"></label>
    <label class="field-label">模型 ID <input data-model-id required maxlength="200" placeholder="例如 gpt-4.1-mini" autocomplete="off" value="${esc(model.id)}"></label>
    <div class="provider-model-actions"><button type="button" class="outline-link" data-test-model>测试连接</button><button type="button" class="icon-button" data-remove-model aria-label="移除此模型">×</button></div>`;
  providerModelsEl.append(row);
  updateModelControls();
  if (focus) $('[data-model-alias]', row).focus();
}

function openProviderEditor(provider = null) {
  if (!suppliers.data || suppliers.busy || settings.busy) return;
  suppliers.editor = { original: provider, revision: suppliers.data.revision, stale: false };
  providerForm.reset();
  $('#provider-dialog-title').textContent = provider ? '编辑供应商' : '新增供应商';
  $('#provider-id').readOnly = Boolean(provider);
  $('#provider-preset-field').hidden = Boolean(provider);
  $('#provider-id').value = provider?.id ?? '';
  $('#provider-label').value = provider?.label ?? '';
  $('#provider-base-url').value = provider?.base_url ?? '';
  $('#provider-key-env').value = provider?.key_env ?? '';
  $('#provider-protocol').value = provider?.protocol ?? 'openai_chat';
  $('#provider-auth').value = provider?.auth ?? 'auto';
  $('#provider-endpoint-mode').value = provider?.endpoint_mode ?? 'base';
  providerModelsEl.replaceChildren();
  for (const model of provider?.models.length ? provider.models : [{}]) addModelRow(model);
  setProviderFeedback(providerFeedbackEl);
  setProviderFeedback(probeFeedbackEl);
  $('#provider-model-catalog').hidden = true;
  $('#provider-model-choice').replaceChildren();
  updateProviderHints();
  renderProviderControls();
  providerDialog.showModal();
  $(provider ? '#provider-label' : '#provider-id').focus();
}

async function refreshProviderDraft() {
  const editor = suppliers.editor;
  if (!editor?.stale || suppliers.busy || settings.busy) return;
  suppliers.busy = true;
  renderSettingsControls();
  try {
    suppliers.data = await api('/api/settings/providers');
    editor.revision = suppliers.data.revision;
    editor.stale = false;
    renderProviders();
    setProviderFeedback(providerFeedbackEl, '已读取最新版本，填写内容已保留。再次保存将更新当前配置，请先核对。');
  } catch (error) {
    setProviderFeedback(providerFeedbackEl, `读取失败，填写内容已保留。${requestMessage(error)}`, 'error');
  } finally {
    suppliers.busy = false;
    renderSettingsControls();
  }
}

async function saveProvider(event) {
  event.preventDefault();
  const editor = suppliers.editor;
  if (!editor || editor.stale || suppliers.busy || settings.busy) return;
  const id = $('#provider-id').value.trim();
  const label = $('#provider-label').value.trim();
  const base_url = $('#provider-base-url').value.trim();
  const protocol = $('#provider-protocol').value;
  const auth = $('#provider-auth').value;
  const endpoint_mode = $('#provider-endpoint-mode').value;
  const key_env = auth === 'none' ? '' : $('#provider-key-env').value.trim();
  const api_key = auth === 'none' || key_env ? '' : $('#provider-api-key').value.trim();
  const models = [...providerModelsEl.children].map(row => ({
    alias: $('[data-model-alias]', row).value.trim(), id: $('[data-model-id]', row).value.trim()
  }));
  const fail = message => setProviderFeedback(providerFeedbackEl, message, 'error');
  if (!editor.original && suppliers.data.providers.some(provider => provider.id === id)) {
    fail('该标识已存在，请改用其他标识，或从列表编辑现有供应商。');
    return;
  }
  if (!label || models.some(model => !model.alias || !model.id)) {
    fail('请填写显示名称和每个模型的别名与 ID。');
    return;
  }
  if (new Set(models.map(model => model.alias)).size !== models.length) {
    fail('同一供应商内的模型别名不能重复。');
    return;
  }
  if (auth !== 'none' && !key_env && !api_key && !editor.original?.has_api_key) {
    fail('请填写 API Key 或密钥环境变量，或选择无认证。');
    return;
  }
  const provider = {
    label, base_url, protocol, auth, endpoint_mode, models,
    ...(key_env ? { key_env } : {}), ...(api_key ? { api_key } : {})
  };
  suppliers.busy = true;
  renderSettingsControls();
  setProviderFeedback(providerFeedbackEl, '正在保存供应商…');
  try {
    suppliers.data = await api('/api/settings/providers', {
      method: 'PUT', body: JSON.stringify({ revision: editor.revision, id, provider })
    });
    providerDialog.close();
    renderProviders();
    setProviderFeedback(providersFeedbackEl, '供应商已保存。', 'success');
    const rolesHadOtherRevision = settings.data && settings.data.revision !== editor.revision;
    await loadSettings(true, { preserveDraft: true, expectedRevision: suppliers.data.revision, rolesHadOtherRevision });
  } catch (error) {
    if (error.status === 409) {
      editor.stale = true;
      fail('配置已在其他地方更新。请读取最新配置，再核对并保存。');
    } else fail(`保存失败，填写内容已保留。${requestMessage(error)}`);
  } finally {
    suppliers.busy = false;
    renderSettingsControls();
  }
}

function clearProbeResults() {
  setProviderFeedback(probeFeedbackEl);
  $('#provider-model-catalog').hidden = true;
  $('#provider-model-choice').replaceChildren();
}

async function runProviderProbe(action, model) {
  const editor = suppliers.editor;
  if (!editor || suppliers.busy || suppliers.probing || settings.busy) return;
  const urlField = $('#provider-base-url');
  if (!urlField.reportValidity()) return;
  const auth = $('#provider-auth').value;
  const key_env = auth === 'none' ? '' : $('#provider-key-env').value.trim();
  const api_key = auth === 'none' || key_env ? '' : $('#provider-api-key').value.trim();
  const body = {
    revision: editor.revision, saved_id: editor.original?.id,
    base_url: urlField.value.trim(), protocol: $('#provider-protocol').value,
    endpoint_mode: $('#provider-endpoint-mode').value, auth,
    key_env: key_env || undefined, api_key: api_key || undefined, model
  };
  if (action === 'models') clearProbeResults();
  suppliers.probing = true;
  renderProviderControls();
  setProviderFeedback(probeFeedbackEl, action === 'models' ? '正在读取模型…' : `正在测试 ${model}…`);
  try {
    const result = await api(`/api/settings/providers/${action}`, { method: 'POST', body: JSON.stringify(body) }, 18000);
    if (action === 'test') {
      setProviderFeedback(probeFeedbackEl, `${result.model} 连接成功（${result.elapsed_ms} ms）。回复：${result.reply}`, 'success');
    } else {
      const choice = $('#provider-model-choice');
      for (const entry of result.models) choice.add(new Option(entry.name === entry.id ? entry.id : `${entry.name} · ${entry.id}`, entry.id));
      $('#provider-model-catalog').hidden = !result.models.length;
      const message = result.models.length ? `已读取 ${result.models.length} 个模型${result.truncated ? '（仅显示部分）' : ''}。`
        : '供应商未返回可用模型，可以手动添加。';
      setProviderFeedback(probeFeedbackEl, message, result.models.length ? 'success' : '');
    }
  } catch (error) {
    if (error.status === 409) editor.stale = true;
    setProviderFeedback(probeFeedbackEl, requestMessage(error), 'error');
  } finally {
    suppliers.probing = false;
    renderProviderControls();
  }
}

function importProviderModel() {
  const id = $('#provider-model-choice').value;
  if (!id) return;
  if ([...providerModelsEl.querySelectorAll('[data-model-id]')].some(input => input.value.trim() === id)) {
    setProviderFeedback(probeFeedbackEl, '该模型已在列表中。');
    return;
  }
  const blank = [...providerModelsEl.children].find(row => !$('[data-model-alias]', row).value.trim() && !$('[data-model-id]', row).value.trim());
  const aliases = new Set([...providerModelsEl.querySelectorAll('[data-model-alias]')].map(input => input.value.trim()));
  const base = id.slice(0, 150);
  let alias = base;
  for (let number = 2; aliases.has(alias); number++) alias = `${base}-${number}`;
  if (blank) {
    $('[data-model-alias]', blank).value = alias;
    $('[data-model-id]', blank).value = id;
    updateModelControls();
  } else if (providerModelsEl.children.length < 50) addModelRow({ id, alias });
  else { setProviderFeedback(probeFeedbackEl, '最多可配置 50 个模型。', 'error'); return; }
  setProviderFeedback(probeFeedbackEl, `已加入 ${id}。`, 'success');
}

function bindProviders() {
  providerAddEl.addEventListener('click', () => openProviderEditor());
  providersReloadEl.addEventListener('click', () => void loadProviders(true));
  providersListEl.addEventListener('click', event => {
    const button = event.target.closest('[data-edit-provider]');
    if (button) openProviderEditor(suppliers.data.providers[Number(button.dataset.editProvider)]);
  });
  providerForm.addEventListener('submit', saveProvider);
  providerConflictEl.addEventListener('click', () => void refreshProviderDraft());
  for (const selector of ['#provider-cancel', '#provider-cancel-bottom']) {
    $(selector).addEventListener('click', () => providerDialog.close());
  }
  providerDialog.addEventListener('cancel', event => {
    if (suppliers.busy || settings.busy || suppliers.probing) event.preventDefault();
  });
  providerDialog.addEventListener('close', () => {
    $('#provider-api-key').value = '';
    suppliers.editor = null;
  });
  $('#provider-preset').addEventListener('change', event => {
    const preset = providerPresets[event.target.value];
    if (!preset) return;
    $('#provider-protocol').value = event.target.value;
    $('#provider-base-url').value = preset.url;
    $('#provider-endpoint-mode').value = 'base';
    clearProbeResults();
    updateProviderHints();
  });
  for (const selector of ['#provider-protocol', '#provider-auth', '#provider-endpoint-mode', '#provider-key-env']) {
    $(selector).addEventListener('input', updateProviderHints);
  }
  $('#provider-model-read').addEventListener('click', () => void runProviderProbe('models'));
  $('#provider-model-import').addEventListener('click', importProviderModel);
  providerModelsEl.addEventListener('input', event => {
    updateModelControls();
    if (event.target.matches('[data-model-id]')) setProviderFeedback(probeFeedbackEl);
  });
  providerForm.addEventListener('input', event => {
    if (event.target.matches('#provider-base-url, #provider-protocol, #provider-auth, #provider-endpoint-mode, #provider-api-key, #provider-key-env')) clearProbeResults();
  });
  $('#provider-model-add').addEventListener('click', () => addModelRow({}, true));
  providerModelsEl.addEventListener('click', event => {
    const test = event.target.closest('[data-test-model]');
    if (test) { void runProviderProbe('test', $('[data-model-id]', test.closest('.provider-model-row')).value.trim()); return; }
    const button = event.target.closest('[data-remove-model]');
    if (!button || providerModelsEl.children.length < 2) return;
    button.closest('.provider-model-row').remove();
    updateModelControls();
    $('#provider-model-add').focus();
  });
}

function sameSelection(a, b) {
  return a === b || (a?.kind === b?.kind && a?.provider === b?.provider && a?.model === b?.model);
}

function setRoleDraft(entry, selection) {
  if (sameSelection(selection, entry.selection)) settings.draft.delete(entry.role);
  else settings.draft.set(entry.role, selection);
}

function modelLabel(binding) {
  return binding ? `${binding.provider} / ${binding.model}` : '未配置';
}

function catalogOptions() {
  return settings.data.providers.flatMap(({ provider, models }) => models.map(model => ({ kind: 'catalog', provider, model })));
}

function settingRoleHtml(entry, index) {
  const selection = settings.draft.has(entry.role) ? settings.draft.get(entry.role) : entry.selection;
  const models = catalogOptions();
  const options = models.map((option, i) => `<option value="catalog:${i}" ${sameSelection(selection, option) ? 'selected' : ''}>${esc(modelLabel(option))}</option>`);
  if (selection?.kind === 'catalog' && !models.some(model => sameSelection(selection, model))) {
    options.unshift(`<option value="existing" selected>${esc(modelLabel(selection))}（未在供应商目录中）</option>`);
  }
  return `<article class="setting-role" data-role-index="${index}">
    <div class="setting-role-head">
      <div><h2>${esc(roleLabel(entry.role))}</h2><p class="setting-role-name mono">${esc(entry.role)}</p></div>
      <p class="setting-source">默认配置 <code>${esc(modelLabel(entry.base))}</code></p>
    </div>
    <div class="setting-controls">
      <label class="field-label">模型来源<select id="settings-choice-${index}" data-setting-source>
        <option value="base" ${selection === null ? 'selected' : ''}>使用默认配置</option>
        ${entry.direct ? `<option value="direct" ${selection?.kind === 'direct' ? 'selected' : ''}>角色专用连接 · ${esc(entry.direct.provider)}</option>` : ''}
        ${options.length ? `<optgroup label="目录模型">${options.join('')}</optgroup>` : ''}
      </select></label>
      ${entry.direct ? `<label class="field-label" data-direct-field ${selection?.kind === 'direct' ? '' : 'hidden'}>模型名称
        <input id="settings-model-${index}" data-setting-model type="text" maxlength="160" value="${esc(selection?.kind === 'direct' ? selection.model : entry.direct.model)}" autocomplete="off" spellcheck="false">
      </label>` : ''}
    </div>
  </article>`;
}

function renderSettingsControls() {
  const invalid = [...settings.draft.values()].some(selection => selection?.kind === 'direct' && !selection.model);
  const busy = settings.busy || suppliers.busy;
  $('#settings-fields').disabled = busy;
  settingsReloadEl.disabled = busy;
  settingsSaveEl.disabled = busy || settings.stale || !settings.draft.size || invalid;
  renderProviderControls();
  settingsDirtyEl.textContent = invalid ? '请输入角色专用连接的模型名称。'
    : settings.draft.size ? `${settings.draft.size} 个角色有未保存的更改` : '没有未保存的更改';
}

function renderSettings() {
  settingsForm.hidden = !settings.data;
  if (settings.data) {
    settingsRolesEl.innerHTML = settings.data.roles.map(settingRoleHtml).join('') || '<p class="overview-empty">没有可配置的角色。</p>';
  }
  renderSettingsControls();
}

function setSettingsFeedback(message = '', kind = '') {
  settingsFeedbackEl.className = `settings-feedback${kind ? ` is-${kind}` : ''}`;
  settingsFeedbackEl.textContent = message;
}

function requestMessage(error) {
  if (error.name === 'AbortError') return '请求超时，请重试。';
  if (!error.status) return '无法从本机服务获取数据，请重试。';
  return `请求失败（HTTP ${error.status}）。${error.serverMessage ? ` ${error.serverMessage}` : ''}`;
}

async function loadSettings(reload = false, { preserveDraft = false, expectedRevision, rolesHadOtherRevision = false } = {}) {
  if (settings.busy || (!reload && settings.data)) return;
  if (reload && !preserveDraft && settings.draft.size && !window.confirm('重新加载成功后将清除未保存的更改。继续吗？')) return;
  settings.busy = true;
  renderSettingsControls();
  setSettingsFeedback('正在读取模型设置…');
  try {
    const data = await api('/api/settings/models');
    const conflict = preserveDraft && settings.draft.size && (rolesHadOtherRevision || expectedRevision && data.revision !== expectedRevision);
    settings.data = data;
    if (!preserveDraft) settings.draft.clear();
    settings.stale = Boolean(conflict);
    if (conflict) setSettingsFeedback('角色配置也已在其他地方更新。请重新加载后再保存。', 'error');
    else setSettingsFeedback(reload && !preserveDraft ? '已重新加载模型设置。' : '', 'success');
    renderSettings();
  } catch (error) {
    const suffix = settings.stale ? ' 请重新加载后再保存。' : '';
    setSettingsFeedback(`无法读取模型设置。${requestMessage(error)}${suffix}`, 'error');
  } finally {
    settings.busy = false;
    renderSettingsControls();
  }
}

async function saveSettings(event) {
  event.preventDefault();
  if (settingsSaveEl.disabled || !settings.data) return;
  settings.busy = true;
  renderSettingsControls();
  setSettingsFeedback('正在保存模型设置…');
  try {
    const revision = settings.data.revision;
    settings.data = await api('/api/settings/models', {
      method: 'PUT',
      body: JSON.stringify({ revision, roles: Object.fromEntries(settings.draft) })
    });
    if (suppliers.data?.revision === revision) suppliers.data.revision = settings.data.revision;
    settings.draft.clear();
    renderSettings();
    setSettingsFeedback('模型设置已保存。', 'success');
  } catch (error) {
    if (error.status === 409) {
      settings.stale = true;
      setSettingsFeedback('模型设置已在其他地方更新。草稿已保留，请点击“重新加载”后再保存。', 'error');
    } else {
      setSettingsFeedback(`保存失败，草稿已保留。${requestMessage(error)}`, 'error');
    }
  } finally {
    settings.busy = false;
    renderSettingsControls();
  }
}

function updateSettingsDraft(event) {
  if (settings.busy) return;
  const row = event.target.closest('[data-role-index]');
  if (!row) return;
  const entry = settings.data.roles[Number(row.dataset.roleIndex)];
  const source = $('[data-setting-source]', row).value;
  const field = $('[data-direct-field]', row);
  if (field) field.hidden = source !== 'direct';
  if (source === 'base') setRoleDraft(entry, null);
  else if (source === 'direct') setRoleDraft(entry, { kind: 'direct', model: $('[data-setting-model]', row).value.trim() });
  else if (source === 'existing') setRoleDraft(entry, entry.selection);
  else {
    const model = catalogOptions()[Number(source.slice('catalog:'.length))];
    if (model) setRoleDraft(entry, model);
  }
  renderSettingsControls();
}

function taskHref(id) { return `#/task/${encodeURIComponent(id)}`; }

function renderHealth() {
  const data = state.health;
  const error = state.healthError;
  const kind = error || data?.ok === false ? 'error' : data ? 'ok' : 'pending';
  const message = error ? '本机监控连接异常' : data?.ok === false ? '本机监控异常' : data ? '本机监控已连接' : '正在连接本机监控…';
  healthServiceEl.className = `health-service is-${kind}`;
  healthServiceEl.innerHTML = `<span class="health-dot"></span><strong>${message}</strong>${data?.now ? `<small>${error ? '上次检查' : '检查时间'} ${esc(formatFull(data.now))}</small>` : ''}`;
  healthCountsEl.innerHTML = FILTERS.slice(1).map(({ key, label }) => `
    <a class="health-card is-${key}" href="#/tasks?status=${key}">
      <span>${label}</span><strong>${esc(data?.counts?.[key] ?? '—')}</strong><small>查看任务 <span aria-hidden="true">→</span></small>
    </a>`).join('');
  const exceptions = data?.exceptions;
  if (!exceptions?.length) {
    const message = error ? requestMessage(error) : data ? '最近没有阻塞或失败的任务。' : '正在读取最近异常…';
    healthExceptionsEl.innerHTML = `<p class="overview-empty">${esc(message)}</p>`;
    return;
  }
  healthExceptionsEl.innerHTML = `<ul class="exception-list">${exceptions.map(task => `
    <li><a class="exception-row" href="${taskHref(task.id)}">
      ${pill(task.status)}
      <span class="exception-copy"><strong>${esc(task.title || task.short_id || task.id)}</strong>${task.blocker?.message ? `<span>${esc(task.blocker.message)}</span>` : ''}</span>
      <span class="exception-time" title="${esc(formatFull(task.updated))}">${esc(relative(task.updated))}</span>
      <span class="exception-arrow" aria-hidden="true">→</span>
    </a></li>`).join('')}</ul>`;
}

function parseHashRoute() {
  const [path, query] = location.hash.slice(1).split('?');
  const match = /^\/task\/([^/]+)$/.exec(path);
  if (match) {
    try { return { page: 'tasks', id: decodeURIComponent(match[1]) }; }
    catch { return { page: 'tasks', id: null, filter: 'all' }; }
  }
  if (path === '/tasks') {
    const filter = new URLSearchParams(query).get('status');
    return { page: 'tasks', id: null, filter: FILTERS.some(item => item.key === filter) ? filter : 'all' };
  }
  return { page: path === '/settings' ? 'settings' : 'health' };
}

function applyHash() {
  const next = parseHashRoute();
  state.route = next.page;
  healthView.hidden = next.page !== 'health';
  tasksView.hidden = next.page !== 'tasks';
  settingsView.hidden = next.page !== 'settings';
  $('#monitor-actions').hidden = next.page === 'settings';
  document.querySelectorAll('[data-page]').forEach(link => {
    if (link.dataset.page === next.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.title = `${next.page === 'health' ? '运行健康' : next.page === 'settings' ? '模型设置' : '任务'} · AI Orchestrator`;
  if (next.page === 'tasks') {
    if (next.filter) {
      state.filter = next.filter;
      state.q = '';
      searchEl.value = '';
    }
    if (next.id !== state.selectedId) {
      state.selectedId = next.id;
      state.detail = state.detailError = null;
      state.expandedFor = null;
      detailRequest = null;
    }
    renderFilters();
    renderList();
    renderDetail(true);
  }
  void refresh(true);
}

function setDefaultExpanded(detail) {
  state.expandedFor = detail.task.id;
  state.expanded = new Set();
  const active = detail.lifecycle.find(node => node.status === 'running' || node.status === 'blocked');
  const node = active ?? (detail.lifecycle.length === 1 ? detail.lifecycle[0] : null);
  if (node) state.expanded.add(node.step_id);
}

async function api(path, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      ...options,
      signal: controller.signal,
      headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers ?? {}) }
    });
    if (!response.ok) {
      const error = new Error(`请求失败（HTTP ${response.status}）`);
      error.status = response.status;
      try {
        const body = await response.json();
        if (typeof body?.error?.message === 'string') error.serverMessage = body.error.message;
      } catch { /* keep the status message. */ }
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

let detailRequest;
let listRequest;
let healthRequest;

async function loadDetail(id) {
  if (!id || detailRequest?.id === id) return;
  const request = { id };
  detailRequest = request;
  try {
    const detail = await api(`/api/tasks/${encodeURIComponent(id)}`);
    if (detailRequest !== request) return;
    // Ignore generated_at so unchanged polls preserve focus and native disclosures.
    const { generated_at, ...content } = detail;
    const unchanged = !state.detailError && state.detail && JSON.stringify(state.detail) === JSON.stringify(content);
    state.detail = content;
    state.detailError = null;
    if (state.expandedFor !== id) setDefaultExpanded(detail);
    if (!unchanged && state.route === 'tasks') renderDetail();
  } catch (error) {
    if (detailRequest !== request) return;
    if (error.status === 404) state.detail = null;
    state.detailError = error;
    if (state.route === 'tasks') renderDetail();
  } finally {
    if (detailRequest === request) detailRequest = null;
  }
}

async function loadTasks() {
  const params = new URLSearchParams({ status: state.filter, q: state.q, limit: '100' });
  const key = params.toString();
  if (listRequest?.key === key) return;
  const request = { key };
  listRequest = request;
  try {
    const data = await api(`/api/tasks?${params}`);
    if (listRequest !== request) return;
    state.tasks = data.tasks;
    state.counts = data.counts;
    state.lastTasksSync = Date.now();
    state.taskError = null;
  } catch (error) {
    if (listRequest === request) state.taskError = error;
  } finally {
    if (listRequest === request) {
      listRequest = null;
      state.loading = false;
      if (state.route === 'tasks') { renderFilters(); renderList(); }
      updateSync();
    }
  }
}

async function loadHealth() {
  if (healthRequest) return;
  healthRequest = true;
  try {
    state.health = await api('/api/health');
    state.healthError = null;
    state.lastHealthSync = Date.now();
  } catch (error) {
    state.healthError = error;
  } finally {
    healthRequest = false;
    renderHealth();
    updateSync();
  }
}

async function refresh(force = false) {
  state.now = Date.now();
  updateSync();
  if (state.route === 'settings') {
    if (force) await Promise.all([loadSettings(), loadProviders()]);
    return;
  }
  if ((!state.auto || document.hidden) && !force) return;
  if (state.route === 'health') await loadHealth();
  else await Promise.all([loadTasks(), loadDetail(state.selectedId)]);
}

function updateSync() {
  state.now = Date.now();
  const health = state.route === 'health';
  const error = health ? state.healthError || state.health?.ok === false : state.taskError;
  const lastSync = health ? state.lastHealthSync : state.lastTasksSync;
  let status = 'pending';
  let message = '连接中…';
  if (error) {
    status = 'error';
    message = '连接异常';
  } else if (!state.auto) {
    status = 'paused';
    message = lastSync ? `已暂停 · ${relative(lastSync)}` : '自动刷新已暂停';
  } else if (lastSync) {
    status = 'live';
    message = `已同步 · ${relative(lastSync)}`;
  }
  syncEl.className = `sync is-${status}`;
  syncTextEl.textContent = message;
}

function applyTheme(theme) {
  const value = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = value;
  themeEl.value = value;
}

function bind() {
  filtersEl.addEventListener('click', event => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    state.filter = button.dataset.filter;
    renderFilters();
    void loadTasks();
  });
  let searchTimer;
  searchEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.route !== 'tasks') return;
      state.q = searchEl.value.trim();
      void loadTasks();
    }, 250);
  });
  autoEl.checked = state.auto;
  autoEl.addEventListener('change', () => {
    state.auto = autoEl.checked;
    localStorage.setItem('orchestrator-monitor-auto', state.auto ? 'on' : 'off');
    updateSync();
    if (state.auto) void refresh(true);
  });
  refreshEl.addEventListener('click', () => void refresh(true));
  bindProviders();
  settingsForm.addEventListener('submit', saveSettings);
  settingsReloadEl.addEventListener('click', () => void Promise.all([loadSettings(true), loadProviders(true)]));
  settingsRolesEl.addEventListener('change', event => {
    if (event.target.matches('[data-setting-source]')) updateSettingsDraft(event);
  });
  settingsRolesEl.addEventListener('input', event => {
    if (event.target.matches('[data-setting-model]')) updateSettingsDraft(event);
  });
  themeEl.addEventListener('change', () => {
    applyTheme(themeEl.value);
    localStorage.setItem('orchestrator-monitor-theme', themeEl.value);
  });
  window.addEventListener('hashchange', applyHash);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
}

function start() {
  applyTheme(localStorage.getItem('orchestrator-monitor-theme'));
  bind();
  renderHealth();
  applyHash();
  setInterval(() => void refresh(), 3000);
  setInterval(updateSync, 1000);
}

start();
