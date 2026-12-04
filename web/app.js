const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'done', label: '已完成' },
  { key: 'failed', label: '失败' },
  { key: 'blocked', label: '阻塞' }
];
const PHASE_LABELS = {
  router: '任务决策', analysis: '任务分析', development: '代码开发', apply_patch: '应用补丁',
  testing: '测试设计', run_tests: '本地测试', documentation: '文档编写', write_docs: '文档写入', review: '代码审查'
};
const ROLE_LABELS = { router: 'JEV', analysis: '分析', development: '开发', testing: '测试', documentation: '文档', review: '审查' };
const STATUS_LABELS = { queued: '排队中', running: '执行中', blocked: '阻塞', failed: '失败', done: '已完成', open: '进行中', waiting: '等待中', retry_waiting: '等待重试', waiting_on_child: '等待子任务' };
const CATEGORY_LABELS = { verified: '已验证', observation: '观察', decision: '决策', open_question: '待确认', retry_authorized: '重试授权', user_approval: '用户授权', retry_scheduled: '已安排重试', analysis_evidence: '分析取证', analysis_result: '分析结论' };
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
const syncEl = $('#sync-state');
const monitorActions = $('#monitor-actions');
const totalEl = $('#task-total');
const themeToggle = $('#theme-toggle');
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
  filtersEl.innerHTML = FILTERS.map(({ key, label }) => `<button type="button" class="filter ${state.filter === key ? 'is-active' : ''}" aria-pressed="${state.filter === key}" data-filter="${key}">${label} <span class="filter-count">${state.counts[key] ?? 0}</span></button>`).join('');
  totalEl.textContent = `(${state.counts.all ?? 0})`;
  if (focused) $(`[data-filter="${focused}"]`, filtersEl)?.focus({ preventScroll: true });
}

function taskItem(task) {
  const route = [task.provider, task.model].filter(Boolean).join(' / ') || (task.current_step?.kind === 'local' ? '本地环境' : '尚无模型记录');
  const selected = state.selectedId === task.id;
  return `<div class="task-list-row" role="listitem"><a class="task is-${esc(task.status)} ${selected ? 'is-selected' : ''}" href="${taskHref(task.id)}" ${selected ? 'aria-current="page"' : ''}>
    <span class="dashboard-task-dot" aria-hidden="true"></span>
    <div class="dashboard-task-content"><div class="dashboard-task-title"><span class="task-title" title="${esc(task.title)}">${esc(task.title)}</span><span class="task-age" title="${esc(formatFull(task.updated))}">${esc(relative(task.updated))}</span></div>
      <div class="task-meta">${pill(task.status)}<span>${task.steps_done} / ${task.steps_total}</span>${task.children_count ? `<span class="task-child-count">${task.children_count} 个子任务</span>` : ''}</div>
      <div class="dashboard-task-model" title="${esc(route)}">${esc(route)}</div>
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

function eventOutputHtml(event) {
  const execution = event.execution;
  const exec = execution
    ? `<div class="exec"><code>${esc(execution.command)}</code><span class="exit ${execution.exit_code === 0 ? 'is-ok' : 'is-bad'}">退出码 ${esc(execution.exit_code)}</span></div>`
    : '';
  const evidence = event.evidence?.length
    ? `<details><summary>证据 / 输出</summary><pre class="block small">${esc(event.evidence.join('\n'))}</pre></details>`
    : '';
  return `${exec}${evidence}`;
}

function eventHtml(event) {
  return `<div class="event">
    <div class="event-head"><span class="event-cat is-${esc(event.category)}">${esc(CATEGORY_LABELS[event.category] ?? event.category)}</span><span>${esc(event.summary)}</span></div>
    <div class="event-meta">${esc(formatFull(event.created))}</div>
    ${eventOutputHtml(event)}
  </div>`;
}

function clockTime(value) {
  return value ? new Date(value).toLocaleTimeString('zh-CN', { hour12: false }) : '—';
}

function elapsedClock(start, end) {
  if (!start || !end) return '—';
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

function dashboardHeading(icon, label, extra = '') {
  return `<div class="dashboard-card-head"><h2><span class="dashboard-icon" aria-hidden="true">${icon}</span>${label}</h2>${extra}</div>`;
}

function taskActionHtml(d) {
  const actions = d.actions;
  const blocker = actions?.blocker ?? d.blocker;
  let action = null;
  if (blocker?.code === 'unknown_call' && blocker.retryable && blocker.call_id) action = { type: 'retry_call', callId: blocker.call_id };
  else if (['transient_retry', 'transient_retry_exhausted'].includes(blocker?.code) && blocker.call_id) action = { type: 'retry_now', callId: blocker.call_id };
  else if (actions?.status === 'blocked' && ['configuration_required', 'runner_required', 'worktree_changed', 'evidence_denied'].includes(blocker?.code)) action = { type: 'resume' };
  if (!action) return '';
  const label = action.type === 'resume' ? '继续任务' : action.type === 'retry_now' ? '立即重试' : '确认后重试';
  return `<button type="button" class="dashboard-action" data-task-action="${esc(action.type)}" data-call-id="${esc(action.callId ?? '')}">${label}</button>`;
}

function graphLinksHtml(d) {
  const relation = d.relation ?? d.task;
  const children = d.children ?? [];
  const parent = relation?.parent_task_id;
  const links = [];
  if (parent) links.push(`<a href="${taskHref(parent)}">父任务 ${esc(parent)}</a>`);
  for (const child of children) {
    const id = child.task_id ?? child.id;
    if (id) links.push(`<a href="${taskHref(id)}">${esc(child.title || id)} · ${esc(statusLabel(child.status))}</a>`);
  }
  const blockerChild = d.actions?.blocker?.child_task_id;
  if (blockerChild && !links.some(link => link.includes(esc(blockerChild)))) links.push(`<a href="${taskHref(blockerChild)}">正在等待的子任务 ${esc(blockerChild)}</a>`);
  return links.length ? `<nav class="dashboard-task-links" aria-label="关联任务">${links.join('')}</nav>` : '';
}

function reportHtml(d) {
  if (d.report === null || d.report === undefined) return '';
  const report = typeof d.report === 'string' ? d.report : JSON.stringify(d.report, null, 2);
  return `<section class="dashboard-card dashboard-report">${dashboardHeading('✓', '任务结果')}<pre class="block">${esc(report)}</pre></section>`;
}

function dashboardHero(d) {
  const { task, worker } = d;
  const current = task.current_step;
  const active = task.status === 'running';
  const percent = task.steps_total ? Math.round(task.steps_done / task.steps_total * 100) : 0;
  const start = worker.claimed_at ?? task.created;
  const phase = current ? stepTitle(current.phase, current.description) : task.status === 'done' ? '已完成' : task.status === 'failed' ? '已失败' : task.status === 'blocked' ? '任务阻塞' : '等待开始';
  return `<section class="dashboard-card dashboard-hero">
    <div class="dashboard-hero-title"><span class="dashboard-emblem" aria-hidden="true">✦</span><div class="dashboard-title-text">
      <h1 title="${esc(task.title)}">${esc(task.title)}</h1><div class="dashboard-task-id"><span>任务 ID</span><code>${esc(task.id)}</code><button type="button" class="dashboard-copy" data-copy="${esc(task.id)}" title="复制任务号" aria-label="复制任务号">▢</button></div>
    </div><div class="dashboard-title-actions">
      <button type="button" class="dashboard-context-button" data-task-panel="request" aria-controls="dashboard-request" aria-expanded="${state.expanded.has('section:request')}">任务请求</button>
      ${taskActionHtml(d)}
      ${d.task.status === 'blocked' ? `<button type="button" class="dashboard-status-button" data-task-panel="blocker" aria-controls="dashboard-blocker" aria-expanded="${state.expanded.has('section:blocker')}" aria-label="查看任务阻塞原因">${pill(task.status)}</button>` : pill(task.status)}
    </div></div>
    <div class="dashboard-hero-metrics">
      <div class="dashboard-metric dashboard-progress"><span>执行进度</span><div><strong>${task.steps_done} / ${task.steps_total}</strong><progress max="100" value="${percent}" aria-label="执行进度 ${percent}%"></progress></div><small>${percent}%</small></div>
      <div class="dashboard-metric"><span>当前阶段</span><div class="dashboard-metric-main"><i class="dashboard-metric-icon dashboard-phase-icon" aria-hidden="true"></i><div><strong title="${esc(phase)}">${esc(phase)}</strong></div></div></div>
      <div class="dashboard-metric"><span>当前模型</span><div class="dashboard-metric-main"><i class="dashboard-metric-icon dashboard-model-icon" aria-hidden="true">✺</i><div><strong title="${esc(task.model ?? '')}">${esc(task.model ?? (current?.kind === 'local' ? '本地环境' : '—'))}</strong>${task.provider ? `<small>${esc(task.provider)}</small>` : ''}</div></div></div>
      <div class="dashboard-metric"><span>已运行时长</span><div class="dashboard-metric-main"><i class="dashboard-metric-icon dashboard-clock" aria-hidden="true"></i><strong ${active && start ? `data-elapsed-start="${start}"` : ''}>${elapsedClock(start, active ? state.now : task.updated)}</strong></div></div>
    </div>
    <section class="dashboard-context" id="dashboard-request" aria-label="任务请求" ${state.expanded.has('section:request') ? '' : 'hidden'}>
      <div class="dashboard-context-meta"><span>发起于 ${esc(formatFull(task.created))}</span>${task.mode ? `<span>${esc(MODE_LABELS[task.mode])}</span>` : ''}</div>${goalHtml(d)}
    </section>
    ${graphLinksHtml(d)}
    ${d.actions?.next_retry_at ? `<p class="dashboard-retry-time">下次重试 <time datetime="${esc(new Date(d.actions.next_retry_at).toISOString())}">${esc(formatFull(d.actions.next_retry_at))}</time></p>` : ''}
    <p class="dashboard-action-feedback" role="status" ${state.taskActionFeedback?.id === task.id ? '' : 'hidden'}>${esc(state.taskActionFeedback?.id === task.id ? state.taskActionFeedback.message : '')}</p>
    ${d.blocker ? `<section class="dashboard-context" id="dashboard-blocker" aria-label="阻塞原因" ${state.expanded.has('section:blocker') ? '' : 'hidden'}>${blockerHtml(d.blocker)}</section>` : ''}
  </section>`;
}

function dashboardStage(node, focused) {
  const status = node.status;
  const phase = stepTitle(node.phase, node.description);
  const description = node.description !== phase ? node.description : '';
  const time = status === 'running' ? elapsedClock(node.started, state.now) : clockTime(node.ended ?? node.started);
  const details = [...node.calls.map(callHtml), ...node.events.map(eventHtml)].join('');
  const icon = { done: '✓', running: '◔', failed: '!', blocked: '!' }[status] ?? '·';
  return `<details class="dashboard-stage is-${esc(status)} ${focused ? 'is-current' : ''}" data-step="${esc(node.step_id)}" ${state.expanded.has(node.step_id) ? 'open' : ''}>
    <summary class="dashboard-stage-row" aria-label="${esc(stepTitle(node.phase, node.description))} · ${esc(statusLabel(status))}">
      <span class="dashboard-stage-dot" aria-hidden="true">${icon}</span><span class="dashboard-stage-index">${String(node.seq).padStart(2, '0')}</span>
      <span class="dashboard-stage-content"><span class="dashboard-stage-title"><strong>${esc(node.phase === 'router' ? 'JEV 任务决策' : stepTitle(node.phase, node.description))}</strong>${roleBadge(node.role)}</span><span class="dashboard-stage-desc" title="${esc(description)}">${esc(description)}</span></span>
      <span class="dashboard-stage-status">${pill(status)}<time ${status === 'running' && node.started ? `data-elapsed-start="${node.started}"` : ''}>${time}</time></span>
    </summary>
    <div class="dashboard-stage-detail">${node.error ? `<p class="dashboard-alert">${esc(node.error.message)}</p>` : ''}${details || '<p class="dashboard-muted">此阶段暂无调用或事件记录。</p>'}</div>
  </details>`;
}

function dashboardLifecycle(d) {
  const focused = d.lifecycle.find(node => node.status === 'running' || node.status === 'blocked');
  const attachedCalls = new Set(d.lifecycle.flatMap(step => step.calls.map(call => call.call_id)));
  const detachedCalls = d.calls.filter(call => !attachedCalls.has(call.call_id));
  return `<section class="dashboard-card dashboard-lifecycle">
    ${dashboardHeading('▤', '任务执行生命周期', `<span class="dashboard-badge ${d.stats.done ? 'is-good' : ''}">${d.stats.done} / ${d.stats.steps} 阶段完成</span>`)}
    <div class="dashboard-stages">${d.lifecycle.map(node => dashboardStage(node, node === focused)).join('') || '<p class="dashboard-empty">暂无执行阶段。</p>'}</div>
    ${detachedCalls.length ? `<details class="dashboard-inline-disclosure" data-section="calls" ${state.expanded.has('section:calls') ? 'open' : ''}><summary>未关联阶段的调用</summary>${detachedCalls.map(callHtml).join('')}</details>` : ''}
  </section>`;
}

function dashboardDecision(d) {
  const { decision, router, bindings, mode } = d.jev;
  const roles = [...new Set([...(decision?.selected ?? []), ...Object.keys(bindings ?? {})])];
  const alternateScores = Object.entries(decision?.scores ?? {}).filter(([role]) => !roles.includes(role));
  const result = decision ? '已决策' : mode === 'manual' ? '手动' : router ? statusLabel(router.status) : '等待决策';
  return `<section class="dashboard-card dashboard-decision">
    ${dashboardHeading('✦', 'JEV 决策', `<span class="dashboard-badge ${decision ? 'is-good' : ''}">${esc(result)}</span>`)}
    ${router ? `<dl class="dashboard-decision-facts"><dt>决策模型</dt><dd>${esc([router.provider, router.model].filter(Boolean).join(' / '))}</dd><dt>决策耗时</dt><dd>${esc(duration(router.elapsed_ms))}</dd></dl>` : ''}
    ${roles.length ? `<div class="dashboard-route-block"><h3>角色与模型路由</h3><ul class="dashboard-routes">${roles.map(role => {
      const step = d.lifecycle.find(node => node.role === role);
      const binding = bindings?.[role];
      const route = binding ? `${binding.provider} / ${binding.model}` : [step?.provider, step?.model].filter(Boolean).join(' / ') || (step?.kind === 'local' ? '本地 Runner' : '待分配');
      const score = decision?.scores?.[role];
      return `<li><span class="dashboard-route-role">${esc(role)}</span><span class="dashboard-route-value" title="${esc(route)}">${esc(route)}</span>${Number.isFinite(score) ? `<span class="dashboard-route-score" title="角色评分" aria-label="角色评分 ${score.toFixed(2)}">${score.toFixed(2)}</span>` : ''}</li>`;
    }).join('')}</ul></div>` : `<p class="dashboard-muted">${mode === 'manual' ? '此任务由手动工作流推进。' : '暂无角色与模型路由记录。'}</p>`}
    ${alternateScores.length ? `<details class="dashboard-inline-disclosure" data-section="scores" ${state.expanded.has('section:scores') ? 'open' : ''}><summary>其他角色评分</summary><dl class="dashboard-score-list">${alternateScores.map(([role, score]) => `<dt>${esc(roleLabel(role))}</dt><dd>${Number.isFinite(score) ? score.toFixed(2) : '—'}</dd>`).join('')}</dl></details>` : ''}
    ${decision?.adjustments?.length ? `<ul class="dashboard-adjustments" aria-label="决策调整">${decision.adjustments.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : ''}
  </section>`;
}

function dashboardWorker(d) {
  const { task, worker } = d;
  const status = worker.alive ? '进程在线' : worker.automatic ? '进程离线' : '手动执行';
  const fields = [
    ['进程 ID', worker.owner],
    ['领取时间', worker.claimed_at ? formatFull(worker.claimed_at) : null],
    ['源工作树', task.worktree?.root],
    ['隔离工作树', worker.checkout],
    ['已修复', worker.repairs ? `${worker.repairs} 次` : null]
  ].filter(([, value]) => value !== null && value !== undefined);
  return `<section class="dashboard-card dashboard-worker">
    ${dashboardHeading('▣', 'Worker 执行环境', `<span class="dashboard-badge ${worker.alive ? 'is-good' : ''}">${status}</span>`)}
    ${fields.length ? `<dl class="dashboard-worker-grid">${fields.map(([label, value]) => `<div><dt>${label}</dt><dd title="${esc(value)}">${esc(value)}</dd></div>`).join('')}</dl>` : '<p class="dashboard-muted">暂无进程或工作树记录。</p>'}
    ${worker.changes ? `<details class="dashboard-inline-disclosure" data-section="changes" ${state.expanded.has('section:changes') ? 'open' : ''}><summary>工作树变更</summary><pre class="block">${esc(worker.changes)}</pre></details>` : ''}
  </section>`;
}

function dashboardEvents(d) {
  const stepByEvent = new Map(d.lifecycle.flatMap(step => step.events.map(event => [event.event_id, step.step_id])));
  const events = d.events.map(event => ({
    time: event.created, text: event.summary, tone: event.category, event, step: stepByEvent.get(event.event_id)
  }));
  if (d.task.created) events.push({ time: d.task.created, text: '任务创建', tone: 'creation' });
  events.sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  const expanded = state.expanded.has('section:events');
  const showAll = events.length > 3 || events.some(({ event, step }) => event && !step && (event.evidence?.length || event.execution));
  return `<section class="dashboard-card dashboard-events">
    ${dashboardHeading('◷', '最近事件', showAll ? `<button type="button" class="dashboard-link" data-task-panel="events" aria-controls="dashboard-event-list" aria-expanded="${expanded}">${expanded ? '收起' : '全部事件'}</button>` : '')}
    ${events.length ? `<ol class="dashboard-events-list" id="dashboard-event-list">${events.map(({ time, tone, text, event, step }, index) => `<li ${index >= 3 ? 'data-older-event' : ''} ${index >= 3 && !expanded ? 'hidden' : ''}>
      <span class="dashboard-event-dot is-${esc(tone)}" aria-hidden="true"></span><time title="${esc(formatFull(time))}">${clockTime(time)}</time>
      ${step ? `<button type="button" class="dashboard-event-link" title="${esc(text)}" data-event-step="${esc(step)}">${esc(text)}</button>` : `<span class="dashboard-event-text" title="${esc(text)}">${esc(text)}</span>`}
      ${event && !step && (event.evidence?.length || event.execution) ? `<div class="dashboard-event-record" ${expanded ? '' : 'hidden'}>${eventOutputHtml(event)}</div>` : ''}
    </li>`).join('')}</ol>` : '<p class="dashboard-muted">暂无事件记录。</p>'}
  </section>`;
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
  } else {
    detailEl.innerHTML = `<div class="detail-inner dashboard-detail-inner">
      ${warning}${dashboardHero(d)}
      <div class="dashboard-columns dashboard-main">${dashboardLifecycle(d)}${dashboardDecision(d)}</div>
      ${reportHtml(d)}
      <div class="dashboard-columns dashboard-bottom">${dashboardWorker(d)}${dashboardEvents(d)}</div>
    </div>`;
    document.title = `${d.task.title} · AI Orchestrator`;
  }
  detailEl.scrollTop = resetScroll ? 0 : scroll;
  attachDetailEvents();
}

async function runTaskAction(button) {
  const id = state.selectedId;
  if (!id || state.taskActionPending) return;
  const action = button.dataset.taskAction;
  const call_id = button.dataset.callId;
  const body = call_id ? { action, call_id } : { action };
  if (action === 'retry_call') {
    if (!window.confirm(`调用 ${call_id} 的上游结果未知，可能已经计费。确认重新发送此调用？`)) return;
    body.user_authorization = `RETRY ${call_id}`;
  }
  state.taskActionPending = id;
  button.disabled = true;
  try {
    await api(`/api/tasks/${encodeURIComponent(id)}/actions`, { method: 'POST', body: JSON.stringify(body) });
    state.taskActionFeedback = { id, message: '已提交任务操作。' };
  } catch (error) {
    state.taskActionFeedback = { id, message: requestMessage(error) };
  } finally {
    state.taskActionPending = null;
    if (state.selectedId === id && state.route === 'tasks') {
      renderDetail();
      if (detailRequest?.id === id) detailRequest = null;
      void Promise.all([loadDetail(id), loadTasks()]);
    }
  }
}

function attachDetailEvents() {
  $('[data-task-action]', detailEl)?.addEventListener('click', event => void runTaskAction(event.currentTarget));
  $('#retry-detail')?.addEventListener('click', () => void loadDetail(state.selectedId));
  detailEl.querySelectorAll('[data-task-panel]').forEach(button => {
    button.addEventListener('click', () => {
      const panel = button.dataset.taskPanel;
      const expanded = button.getAttribute('aria-expanded') === 'true';
      const key = `section:${panel}`;
      if (expanded) state.expanded.delete(key); else state.expanded.add(key);
      button.setAttribute('aria-expanded', String(!expanded));
      const target = document.getElementById(button.getAttribute('aria-controls'));
      if (panel === 'events') {
        button.textContent = expanded ? '全部事件' : '收起';
        target.querySelectorAll('[data-older-event], .dashboard-event-record').forEach(item => { item.hidden = expanded; });
      } else {
        target.hidden = expanded;
      }
    });
  });
  detailEl.querySelectorAll('[data-event-step]').forEach(button => {
    button.addEventListener('click', () => {
      const stage = $(`[data-step="${CSS.escape(button.dataset.eventStep)}"]`, detailEl);
      if (!stage) return;
      stage.open = true;
      $('summary', stage).focus({ preventScroll: true });
      stage.scrollIntoView({ block: 'nearest' });
    });
  });
  detailEl.querySelectorAll('details[data-step], details[data-section]').forEach(node => {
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
    if (router.data?.revision === editor.revision) router.data.revision = suppliers.data.revision;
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

const router = { data: null, busy: false };
const routerForm = $('#router-form');
const routerKeyEl = $('#router-api-key');
const routerProxyEl = $('#router-proxy-url');
const routerClearEl = $('#router-clear-key');
const routerStatusEl = $('#router-status');

function renderRouter() {
  $('#router-fields').disabled = router.busy || !router.data;
  $('#router-save').disabled = router.busy || !router.data;
  routerClearEl.disabled = router.data?.key_source !== 'local';
  routerKeyEl.disabled = routerClearEl.checked;
  $('#router-key-state').textContent = router.data ? `${router.data.model} · ${
    { local: '已保存本机密钥', environment: '使用进程环境变量', missing: '未配置密钥' }[router.data.key_source]}` : '';
}

async function loadRouter(reload = false) {
  if (router.busy || (!reload && router.data)) return;
  router.busy = true;
  renderRouter();
  try {
    const previous = router.data;
    const next = await api('/api/settings/router');
    if (!previous || routerProxyEl.value === previous.proxy_url) routerProxyEl.value = next.proxy_url;
    router.data = next;
    setProviderFeedback(routerStatusEl);
  } catch (error) {
    setProviderFeedback(routerStatusEl, `无法读取决策设置。${requestMessage(error)}`, 'error');
  } finally {
    router.busy = false;
    renderRouter();
  }
}

async function saveRouter(event) {
  event.preventDefault();
  if (router.busy || !router.data) return;
  const { revision } = router.data;
  const apiKey = routerKeyEl.value.trim();
  const clear = routerClearEl.checked;
  const proxy = routerProxyEl.value.trim();
  router.busy = true;
  renderRouter();
  try {
    router.data = await api('/api/settings/router', {
      method: 'PUT', body: JSON.stringify({ revision,
        ...(clear ? { clear_api_key: true } : apiKey ? { api_key: apiKey } : {}),
        ...(proxy !== router.data.proxy_url ? { proxy_url: proxy } : {}) })
    });
    if (settings.data?.revision === revision) settings.data.revision = router.data.revision;
    if (suppliers.data?.revision === revision) suppliers.data.revision = router.data.revision;
    routerKeyEl.value = '';
    routerClearEl.checked = false;
    routerProxyEl.value = router.data.proxy_url;
    setProviderFeedback(routerStatusEl, '决策设置已保存。', 'success');
  } catch (error) {
    setProviderFeedback(routerStatusEl, error.status === 409
      ? '决策设置已在别处更新。请重新加载并核对后保存。'
      : `无法保存决策设置。${requestMessage(error)}`, 'error');
  } finally {
    router.busy = false;
    renderRouter();
  }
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
    if (router.data?.revision === revision) router.data.revision = settings.data.revision;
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
  return { page: path === '/settings' ? 'settings' : path === '/health' ? 'health' : 'tasks', id: null, filter: 'all' };
}

function applyHash() {
  const next = parseHashRoute();
  state.route = next.page;
  healthView.hidden = next.page !== 'health';
  tasksView.hidden = next.page !== 'tasks';
  settingsView.hidden = next.page !== 'settings';
  const showTasks = next.page === 'tasks';
  document.body.classList.toggle('is-task-view', showTasks);
  monitorActions.hidden = next.page === 'settings';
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
  const params = new URLSearchParams({ status: state.filter, q: state.q, limit: '100', roots: '1' });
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
      if (state.route === 'tasks') {
        if (!state.taskError && !state.selectedId && state.tasks.length) {
          state.selectedId = state.tasks[0].id;
          renderDetail(true);
          void loadDetail(state.selectedId);
        }
        renderFilters();
        renderList();
      }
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
    if (force) await Promise.all([loadSettings(), loadProviders(), loadRouter()]);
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
  syncTextEl.textContent = status === 'live' ? '已连接' : status === 'paused' ? '已暂停' : message;
  syncEl.title = message;
  if (state.route === 'tasks') detailEl.querySelectorAll('[data-elapsed-start]').forEach(element => {
    element.textContent = elapsedClock(Number(element.dataset.elapsedStart), state.now);
  });
}

function applyTheme(theme) {
  const value = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = value;
  const next = value === 'dark' ? '切换浅色主题' : '切换深色主题';
  themeToggle.textContent = value === 'dark' ? '☀' : '◐';
  themeToggle.setAttribute('aria-label', next);
  themeToggle.title = next;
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
  themeToggle.addEventListener('click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(theme);
    localStorage.setItem('orchestrator-monitor-theme', theme);
  });
  refreshEl.addEventListener('click', () => void refresh(true));
  bindProviders();
  routerForm.addEventListener('submit', saveRouter);
  routerClearEl.addEventListener('change', renderRouter);
  renderRouter();
  settingsForm.addEventListener('submit', saveSettings);
  settingsReloadEl.addEventListener('click', () => void Promise.all([loadSettings(true), loadProviders(true), loadRouter(true)]));
  settingsRolesEl.addEventListener('change', event => {
    if (event.target.matches('[data-setting-source]')) updateSettingsDraft(event);
  });
  settingsRolesEl.addEventListener('input', event => {
    if (event.target.matches('[data-setting-model]')) updateSettingsDraft(event);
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
