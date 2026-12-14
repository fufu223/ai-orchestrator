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
const PHASE_DESCRIPTIONS = {
  router: '选择任务所需的角色', analysis: '调查请求并给出结论', development: '提出实现方案或修复补丁',
  apply_patch: '检查并应用补丁', testing: '设计测试与预期结果', run_tests: '运行验证命令并记录结果',
  documentation: '根据执行结果起草文档', write_docs: '检查并在本地写入文档', review: '审查改动和验证记录'
};
const ROLE_LABELS = { router: 'JEV', analysis: '分析', development: '开发', testing: '测试', documentation: '文档', review: '审查' };
const STATUS_LABELS = { queued: '排队中', running: '执行中', blocked: '阻塞', failed: '失败', done: '已完成', open: '进行中', waiting: '等待中', retry_waiting: '等待重试', waiting_on_child: '等待子任务', unknown: '结果未知' };
const CATEGORY_LABELS = { verified: '已验证', observation: '观察', decision: '决策', open_question: '待确认', retry_authorized: '重试授权', user_approval: '用户授权', retry_scheduled: '已安排重试', analysis_evidence: '分析取证', analysis_result: '分析结论', child_dismissed: '忽略失败子任务' };
const MODE_LABELS = { workspace_write: '自动 · 可写工作树', read_only: '自动 · 只读' };

const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_WARN = '<svg class="banner-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/></svg>';
const ICON_MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg>';
const ICON_SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>';
const ICON_CHEVRON = '<svg class="environment-command-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

const ACTIVITY_LABELS = {
  idle: '空闲监听中',
  routing: 'JEV 决策中',
  calling_model: '调用模型中',
  streaming: '流式生成中',
  local_exec: '本地执行中'
};

const state = {
  tasks: [], counts: {}, filter: 'all', q: '',
  selectedId: null, detail: null, detailError: null,
  expanded: new Set(), expandedFor: null,
  uiExpanded: new Set(), uiInit: new Set(),
  route: 'health',
  health: null, healthError: null,
  workerSummary: null, workerPending: false,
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
const environmentView = $('#environment-view');
const environment = { data: null, error: null, busy: false, request: null, lastSync: null, feedback: '' };
const healthServiceEl = $('#health-service');
const healthCountsEl = $('#health-counts');
const healthExceptionsEl = $('#health-exceptions');
const healthRecentTasksEl = $('#health-recent-tasks');
const topbarWorkerEl = $('#topbar-worker');
const topbarWorkerTextEl = $('#topbar-worker-text');
const topbarWorkerBtnEl = $('#topbar-worker-btn');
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
const toastRegion = $('#toast-region');
const confirmDialog = $('#confirm-dialog');
const confirmForm = $('#confirm-form');

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ESC[ch]);
const fullTime = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const shortTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

function showToast(message, kind = 'info') {
  if (!toastRegion || !message) return;
  while (toastRegion.children.length >= 3) toastRegion.firstElementChild.remove();
  const item = document.createElement('div');
  item.className = `toast is-${kind}`;
  item.setAttribute('role', 'status');
  item.innerHTML = `<span class="toast-dot" aria-hidden="true"></span><span class="toast-msg">${esc(message)}</span><button type="button" class="toast-close" aria-label="关闭提示">×</button>`;
  const remove = () => { if (item.isConnected) item.remove(); };
  $('.toast-close', item).addEventListener('click', remove);
  toastRegion.append(item);
  setTimeout(remove, 3500);
}

let activeConfirmResolve = null;
function openConfirmDialog({ title, message, submitLabel = '确认', callId = null }) {
  if (activeConfirmResolve) activeConfirmResolve(false);
  return new Promise(resolve => {
    activeConfirmResolve = value => {
      activeConfirmResolve = null;
      resolve(value);
    };
    $('#confirm-dialog-title').textContent = title;
    $('#confirm-dialog-message').textContent = message;
    const submitBtn = $('#confirm-submit');
    submitBtn.textContent = submitLabel;
    submitBtn.disabled = false;
    const verifyBlock = $('#confirm-verify-block');
    if (callId) {
      verifyBlock.hidden = false;
      $('#confirm-call-id').textContent = callId;
      $('#confirm-copy-call').onclick = async () => {
        try {
          await navigator.clipboard.writeText(callId);
          showToast('已复制调用编号。', 'success');
        } catch {
          showToast('复制失败，请手动选中编号。', 'error');
        }
      };
    } else {
      verifyBlock.hidden = true;
    }
    const finish = result => {
      if (confirmDialog.open) confirmDialog.close();
      activeConfirmResolve?.(result);
    };
    confirmForm.onsubmit = event => {
      event.preventDefault();
      if (!submitBtn.disabled) finish(true);
    };
    $('#confirm-cancel').onclick = () => finish(false);
    $('#confirm-close').onclick = () => finish(false);
    confirmDialog.oncancel = () => { activeConfirmResolve?.(false); };
    confirmDialog.showModal();
    submitBtn.focus();
  });
}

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
  if (ms < 1000) return `${ms} 毫秒`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} 秒`;
  return `${Math.floor(ms / 60000)} 分 ${Math.floor((ms % 60000) / 1000)} 秒`;
}
function statusLabel(status) { return STATUS_LABELS[status] ?? status ?? '—'; }
function phaseLabel(phase) { return PHASE_LABELS[phase] ?? (phase || '手动步骤'); }
function stepTitle(phase, description) {
  if (phase) return phaseLabel(phase);
  const text = String(description ?? '').trim();
  return text ? (text.length > 42 ? `${text.slice(0, 42)}…` : text) : '手动步骤';
}
function stepDescription(phase, description) {
  if (!description) return '';
  const systemDescriptions = {
    'Select roles with Jev': '选择任务所需的角色',
    'Define requirements and acceptance cases.': '整理需求和验收条件',
    'Propose the implementation or repair.': '提出实现方案或修复补丁',
    'Inspect and apply the proposed changes locally.': '检查并应用补丁',
    'Design test cases and expected outcomes.': '设计测试与预期结果',
    'Run the project build/tests locally and record command, exit code and results.': '运行本地构建和测试，并记录命令、退出码及结果',
    'Draft documentation based on observed outcomes.': '根据已观察到的结果起草文档',
    'Review and write the documentation locally.': '检查并在本地写入文档',
    'Review the supplied facts.': '审查已提供的事实'
  };
  return systemDescriptions[description] ?? PHASE_DESCRIPTIONS[phase] ?? description;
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
  const sig = JSON.stringify([state.filter, FILTERS.map(f => state.counts[f.key] ?? 0), state.counts.all ?? 0]);
  if (filtersEl.dataset.sig === sig) return;
  filtersEl.dataset.sig = sig;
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
    <div class="dashboard-task-content">
      <div class="dashboard-task-title">
        <span class="task-title" title="${esc(task.title)}">${esc(task.title)}</span>
        ${pill(task.status)}
      </div>
      <div class="task-meta">
        <span class="task-meta-left"><span class="mono">${task.steps_done} / ${task.steps_total}</span><span>·</span><span class="dashboard-task-model" title="${esc(route)}">${esc(route)}</span></span>
        <span class="task-age" data-relative-time="${task.updated || ''}" title="${esc(formatFull(task.updated))}">${esc(relative(task.updated))}</span>
      </div>
      ${task.children_count ? `<div class="task-child-count">${task.children_count} 个子任务</div>` : ''}
    </div>
  </a></div>`;
}

function snapshotDisclosures(root, targetSet) {
  const scrolls = new Map();
  if (!root) return scrolls;
  root.querySelectorAll('details[data-disclosure]').forEach(node => {
    const key = node.dataset.disclosure;
    if (!key) return;
    if (node.open) targetSet.add(key);
    else targetSet.delete(key);
  });
  root.querySelectorAll('[data-scroll-key]').forEach(node => {
    if (node.scrollTop > 0) scrolls.set(node.dataset.scrollKey, node.scrollTop);
  });
  return scrolls;
}

function restoreScrollPositions(root, scrolls) {
  if (!root || !scrolls?.size) return;
  root.querySelectorAll('[data-scroll-key]').forEach(node => {
    const saved = scrolls.get(node.dataset.scrollKey);
    if (saved) node.scrollTop = saved;
  });
}

function renderList() {
  const scroll = listEl.scrollTop;
  const sig = JSON.stringify([
    state.loading && !state.tasks.length,
    state.taskError ? `${state.taskError.status}:${state.taskError.serverCode}:${state.taskError.message}` : null,
    state.filter,
    state.q,
    state.selectedId,
    state.tasks.map(t => [t.id, t.status, t.steps_done, t.steps_total, t.provider, t.model, t.updated, t.children_count, t.title])
  ]);
  if (listEl.dataset.signature === sig) return;
  listEl.dataset.signature = sig;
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
  return `<div class="goal">
    <p>${esc(task.goal)}</p>
    ${lists.length ? `<div class="goal-lists">${lists.join('')}</div>` : ''}
  </div>`;
}

const TASK_PROBLEMS = {
  configuration_required: ['任务所需模型的配置不完整。', '补齐下方配置项后，继续原任务。'],
  runner_required: ['工作树尚未配置可运行的本地验证命令。', '配置验证命令后，继续原任务。'],
  worktree_changed: ['当前 Git 分支或提交与任务启动时不一致。', '确认并恢复任务记录中的分支和提交后，继续原任务。'],
  worktree_unavailable: ['无法读取任务记录中的 Git 工作树。', '检查工作树路径、Git 和仓库提交。'],
  unknown_call: ['上游调用未返回可确认的结果，可能已经计费。', '核对上游状态后，在原任务上确认是否重试此调用。'],
  transient_retry: ['上游服务暂时无法处理请求，任务已安排重试。', '等待下次重试，或在原任务上立即重试。'],
  transient_retry_exhausted: ['自动重试已停用或达到次数上限。', '确认上游服务恢复后，可在原任务上立即重试。'],
  upstream_error: ['模型供应商未返回可用响应，记录不足以确定具体原因。', '核对供应商端点、密钥和服务状态。'],
  router_unusable_response: ['路由服务未返回可用响应，无法完成角色选择。', '核对路由服务的端点、密钥和网络连接。'],
  router_http_error: ['路由服务返回了错误状态。', '根据响应状态检查服务。'],
  router_invalid_response: ['路由服务的响应缺少必需数据或格式不符合要求。', '核对路由接口和响应格式。'],
  analysis_result_invalid: ['分析模型返回的数据格式不符合要求。', '检查该阶段的执行结果，再在原任务记录上处理。'],
  analysis_blocked: ['分析模型无法完成调查。', '检查该阶段的执行结果及需要补充的资料。'],
  analysis_evidence_budget: ['分析已用完取证次数，仍未得出结论。', '检查已收集的证据和尚未解决的问题。'],
  analysis_child_budget: ['任务已达到模型可创建的子任务数上限。', '查看原任务下已有的子任务结果。'],
  evidence_denied: ['项目证据未获准发送给该角色模型。', '检查工作树和角色的证据访问配置后，继续原任务。'],
  analysis_evidence_denied: ['分析请求的文件不在允许的取证范围内。', '检查该阶段的证据请求。'],
  invalid_patch: ['开发模型返回的内容不是可应用的 Git 统一差异补丁。', '在原任务关联的检出目录中接手修复。'],
  patch_rejected: ['Git 无法在任务检出目录应用生成的补丁。', '在原任务关联的检出目录核对补丁和目标文件。'],
  tests_failed: ['本地验证命令以非零退出码结束。', '查看测试阶段的命令、退出码和输出。'],
  runner_start_failed: ['本地验证命令无法启动。', '检查可执行文件路径和运行环境。'],
  runner_interrupted: ['本地验证被中断，没有返回退出码。', '检查本地运行环境和阶段记录。'],
  runner_path: ['验证目录路径含运行器无法处理的字符。', '检查任务检出目录路径。'],
  checkout_failed: ['无法从任务记录的提交创建隔离检出目录。', '检查该提交与本地检出目录权限。'],
  checkout_path: ['编排器数据目录位于源工作树内，无法创建隔离检出目录。', '将编排器数据目录设在源工作树之外。'],
  local_execution_interrupted: ['执行器在本地阶段结束前退出。', '检查原任务的检出目录和已执行的步骤。'],
  worker_error: ['执行器异常退出，当前记录没有更具体的原因。', '检查执行器日志和任务检出目录。'],
  child_blocked: ['此任务依赖的子任务已失败或阻塞。', '打开关联子任务查看原因；若子任务已失败，可忽略并继续父任务或取消任务。'],
  waiting_on_child: ['正在等待必需的子任务完成。', '可打开关联子任务查看进度。'],
  cancelled: ['任务已由用户取消。', '如需重新执行，可提交新任务。'],
  invalid_retry: ['原调用上下文、配置或出站参数已变更，无法直接沿用原调用重试。', '核对配置是否变化，或提交新任务。'],
  assignment_conflict: ['步骤绑定的角色或模型与当前请求不一致。', '检查任务绑定与配置，或提交新任务。'],
  step_conflict: ['当前步骤已被占用或已有不同的调用记录。', '刷新任务详情核对步骤状态。'],
  missing_key: ['当前模型供应商缺少可用密钥。', '请在模型设置或 Worker 环境变量中补齐密钥后继续。'],
  document_write_failed: ['无法在任务工作树写入文档草稿。', '检查工作树权限或已有同名文件。'],
  missing_artifact: ['缺少前序模型产物或任务检出目录，无法继续本地步骤。', '检查前一阶段输出或重新提交任务。'],
  unusable_response: ['模型返回的数据格式无效或超过长度限制。', '检查该阶段的调用结果和供应商响应。']
};

function taskProblem(value) {
  if (value?.code === 'analysis_result_invalid' && value.message === 'Invalid evidence search path in analysis result.') {
    return ['分析模型返回了不符合要求的取证搜索路径。', '查看任务分析阶段的取证请求。'];
  }
  const description = TASK_PROBLEMS[value?.code];
  if (value?.code === 'analysis_blocked' && /[\u3400-\u9fff]/u.test(value.message ?? '')) {
    return [value.message, description[1]];
  }
  if (description) return description;
  if (value?.message) {
    return [`任务异常（${value.code || 'error'}）：${value.message}`, '检查原任务的阶段记录和执行器日志。'];
  }
  return ['任务记录未提供可识别的失败原因。', '检查原任务的阶段和执行器日志。'];
}

function diagnosticText(diagnostic) {
  const status = diagnostic.http_status;
  const progress = { waiting_first_response: '等待首个模型内容超过限制。', idle_timeout: '模型内容超过配置的无进展时限。',
    stream_interrupted: '模型响应流中断，已保留当前阶段供安全恢复。', stream_incomplete: '模型响应流未完整结束，结果未提交。',
    stream_unsupported: '供应商未返回流式响应，请核对流式配置。', stream_invalid: '供应商返回了无效的流式数据。',
    stream_upstream: '供应商在流式响应中报告了错误。',
    request_timeout: '模型请求达到配置的最长等待时间。' };
  if (Object.hasOwn(progress, diagnostic.code)) return progress[diagnostic.code];
  const known = { 401: '供应商拒绝鉴权，请检查密钥。', 403: '供应商拒绝访问，请检查账号权限。',
    408: '供应商返回请求超时。', 429: '供应商限制了请求频率或额度。', 503: '供应商服务暂不可用。' };
  return `${known[status] ?? taskProblem(diagnostic)[0]}${status ? `（HTTP ${status}）` : ''}`;
}

function issueText(issue) {
  const field = issue.field ?? '';
  if (field.endsWith('.api_key') || field === 'router.key_env') return '缺少密钥，请在设置中补齐。';
  if (field.endsWith('.test')) return '请配置容器测试命令。';
  if (field.endsWith('.check')) return '请配置本地验证命令。';
  return '请检查此项的配置是否完整且格式正确。';
}

function blockerHtml(d) {
  const { task } = d;
  const blocker = d.blocker ?? d.actions?.blocker;
  const failed = task.status === 'failed';
  const [reason, next] = taskProblem(blocker);
  const call = blocker?.call_id ? d.calls.find(item => item.call_id === blocker.call_id) : null;
  const localFailure = d.lifecycle.findLast(node => node.events.some(event => event.execution && event.execution.exit_code !== 0));
  const step = (call && d.lifecycle.find(node => node.calls.some(item => item.call_id === call.call_id)))
    || (blocker?.code === 'tests_failed' && localFailure) || task.current_step || (failed && d.lifecycle.findLast(node => node.status !== 'done'));
  const exitCode = blocker?.code === 'tests_failed'
    ? localFailure?.events.findLast(event => event.execution && event.execution.exit_code !== 0)?.execution.exit_code : null;
  const issues = blocker?.issues?.length
    ? `<ul class="issue-list">${blocker.issues.map(issue => `<li><code>${esc(issue.field || issue.path)}</code> ${esc(issueText(issue))}</li>`).join('')}</ul>`
    : '';
  return `<div class="banner ${failed ? '' : 'banner-soft'}">
    ${ICON_WARN}
    <div>
      <h3>${failed ? '失败原因' : task.status === 'retry_waiting' ? '重试原因' : task.status === 'waiting_on_child' ? '等待原因' : '阻塞原因'}</h3>
      ${step ? `<p>阶段：${esc(stepTitle(step.phase, step.description))}</p>` : ''}
      <p>${esc(reason)}${exitCode == null ? '' : `（退出码 ${esc(exitCode)}）`}</p>
      ${call?.diagnostic ? `<p>${esc(diagnosticText(call.diagnostic))}${call.elapsed_ms == null ? '' : ` 耗时 ${esc(duration(call.elapsed_ms))}。`}</p>` : ''}
      ${issues}
      <p>${esc(next)}</p>
      ${blocker?.command ? `<p>处理命令：<code>${esc(blocker.command)}</code></p>` : ''}
    </div>
  </div>`;
}

function callHtml(call) {
  const key = `call:${call.call_id}:result`;
  const diag = call.diagnostic
    ? `<div class="diag">${esc(diagnosticText(call.diagnostic))}</div>`
    : '';
  const result = call.result
    ? `<details data-disclosure="${esc(key)}" ${state.expanded.has(key) ? 'open' : ''}><summary>执行结果摘要</summary><pre class="block" data-scroll-key="${esc(key)}">${esc(call.result)}</pre></details>`
    : '';
  const streamTag = call.role !== 'router'
    ? `<span class="tag ${call.stream ? 'is-stream' : ''}">${call.stream ? '流式' : '非流式'}</span>`
    : '';
  const ttft = call.first_token_ms != null ? `<span>首字 ${esc(duration(call.first_token_ms))}</span>` : '';
  return `<div class="call">
    <div class="call-head">${pill(call.status)}<span class="call-role">${esc(roleLabel(call.role))}</span>
      <span class="tag">第 ${call.attempt_no} 次</span>${streamTag}
      <span class="call-model">${esc(call.provider)} / ${esc(call.model)}</span></div>
    <div class="call-meta"><span>${esc(formatFull(call.started))}</span><span>${esc(duration(call.elapsed_ms))}</span>${ttft}${tokens(call.usage) ? `<span>${esc(tokens(call.usage))}</span>` : ''}${call.retry_of_call_id ? '<span>重试调用</span>' : ''}</div>
    ${call.status === 'running' && call.role !== 'router' ? `<p class="dashboard-muted">${call.progress_state === 'streaming' ? '生成中' : '等待模型响应'}</p>` : ''}
    ${call.last_progress_at ? `<p class="dashboard-muted">最近模型进度 <time>${esc(formatFull(call.last_progress_at))}</time></p>` : ''}
    ${diag}${result}
  </div>`;
}

function eventOutputHtml(event) {
  const key = `event:${event.event_id}:evidence`;
  const execution = event.execution;
  const exec = execution
    ? `<div class="exec"><code>${esc(execution.command)}</code><span class="exit ${execution.exit_code === 0 ? 'is-ok' : 'is-bad'}">退出码 ${esc(execution.exit_code)}</span></div>`
    : '';
  const evidence = event.evidence?.length
    ? `<details data-disclosure="${esc(key)}" ${state.expanded.has(key) ? 'open' : ''}><summary>证据 / 输出</summary><pre class="block small" data-scroll-key="${esc(key)}">${esc(event.evidence.join('\n'))}</pre></details>`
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
  const buttons = [];
  let primary = null;
  if (blocker?.code === 'unknown_call' && blocker.retryable && blocker.call_id) primary = { type: 'retry_call', callId: blocker.call_id };
  else if (['transient_retry', 'transient_retry_exhausted'].includes(blocker?.code) && blocker.call_id) primary = { type: 'retry_now', callId: blocker.call_id };
  else if (actions?.status === 'blocked' && (['configuration_required', 'runner_required', 'worktree_changed', 'evidence_denied'].includes(blocker?.code)
    || (blocker?.code === 'child_blocked' && blocker?.child_status === 'failed'))) primary = { type: 'resume' };
  if (primary) {
    const label = primary.type === 'resume' ? '继续任务' : primary.type === 'retry_now' ? '立即重试' : '确认后重试';
    buttons.push(`<button type="button" class="dashboard-action" data-task-action="${esc(primary.type)}" data-call-id="${esc(primary.callId ?? '')}">${label}</button>`);
  }
  const status = actions?.status ?? d.task?.status;
  if (d.worker?.automatic && ['queued', 'blocked', 'retry_waiting', 'waiting_on_child'].includes(status) && blocker?.code !== 'cancelled') {
    buttons.push('<button type="button" class="outline-link" data-task-action="cancel">取消任务</button>');
  }
  return buttons.join('');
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
  const modelText = [task.provider, task.model].filter(Boolean).join(' / ') || (current?.kind === 'local' ? '本地环境' : '—');
  return `<section class="dashboard-card dashboard-hero">
    <div class="dashboard-hero-title">
      <div class="dashboard-title-text">
        <h1 title="${esc(task.title)}">${esc(task.title)}</h1>
        <div class="dashboard-task-id"><span>任务 ID</span><code>${esc(task.id)}</code><button type="button" class="dashboard-copy" data-copy="${esc(task.id)}" title="复制任务号" aria-label="复制任务号">${ICON_COPY}</button></div>
      </div>
      <div class="dashboard-title-actions">
        <button type="button" class="dashboard-context-button" data-task-panel="request" aria-controls="dashboard-request" aria-expanded="${state.expanded.has('section:request')}">任务请求</button>
        ${taskActionHtml(d)}
        ${pill(task.status)}
      </div>
    </div>
    <div class="dashboard-hero-metrics">
      <div class="dashboard-metric">
        <span>执行进度</span>
        <div class="dashboard-progress-row"><strong>${task.steps_done} / ${task.steps_total}</strong><progress max="100" value="${percent}" aria-label="执行进度 ${percent}%"></progress></div>
      </div>
      <div class="dashboard-metric"><span>当前阶段</span><strong title="${esc(phase)}">${esc(phase)}</strong></div>
      <div class="dashboard-metric"><span>当前模型</span><strong class="mono" title="${esc(modelText)}">${esc(modelText)}</strong></div>
      <div class="dashboard-metric"><span>已运行时长</span><strong class="mono" ${active && start ? `data-elapsed-start="${start}"` : ''}>${elapsedClock(start, active ? state.now : task.updated)}</strong></div>
    </div>
    <section class="dashboard-context" id="dashboard-request" aria-label="任务请求" ${state.expanded.has('section:request') ? '' : 'hidden'}>
      <div class="dashboard-context-meta"><span>发起于 ${esc(formatFull(task.created))}</span>${task.mode ? `<span>${esc(MODE_LABELS[task.mode])}</span>` : ''}</div>${goalHtml(d)}
    </section>
    ${graphLinksHtml(d)}
    ${d.actions?.next_retry_at ? `<p class="dashboard-retry-time">下次重试 <time datetime="${esc(new Date(d.actions.next_retry_at).toISOString())}">${esc(formatFull(d.actions.next_retry_at))}</time></p>` : ''}
    <p class="dashboard-action-feedback" role="status" ${state.taskActionFeedback?.id === task.id ? '' : 'hidden'}>${esc(state.taskActionFeedback?.id === task.id ? state.taskActionFeedback.message : '')}</p>
  </section>`;
}

function dashboardStage(node, focused) {
  const status = node.status;
  const phase = stepTitle(node.phase, node.description);
  const translated = stepDescription(node.phase, node.description);
  const description = translated === phase ? '' : translated;
  const time = status === 'running' ? elapsedClock(node.started, state.now) : clockTime(node.ended ?? node.started);
  const details = [...node.calls.map(callHtml), ...node.events.map(eventHtml)].join('');
  const icon = { done: '✓', running: '●', failed: '!', blocked: '!' }[status] ?? '';
  const stepKey = `step:${node.step_id}`;
  const modelText = [node.provider, node.model].filter(Boolean).join(' / ');
  return `<details class="dashboard-stage is-${esc(status)} ${focused ? 'is-current' : ''}" data-step="${esc(node.step_id)}" data-disclosure="${esc(stepKey)}" ${state.expanded.has(stepKey) ? 'open' : ''}>
    <summary class="dashboard-stage-row" aria-label="${esc(phase)} · ${esc(statusLabel(status))}">
      <span class="dashboard-stage-dot" aria-hidden="true">${icon}</span>
      <span class="dashboard-stage-index">${String(node.seq).padStart(2, '0')}</span>
      <span class="dashboard-stage-content"><span class="dashboard-stage-title"><strong>${esc(node.phase === 'router' ? 'JEV 任务决策' : phase)}</strong>${roleBadge(node.role)}${modelText ? `<span class="dashboard-stage-model" title="${esc(modelText)}">${esc(modelText)}</span>` : ''}</span><span class="dashboard-stage-desc" title="${esc(description)}">${esc(description)}</span></span>
      <span class="dashboard-stage-status">${pill(status)}<time ${status === 'running' && node.started ? `data-elapsed-start="${node.started}"` : ''}>${time}</time></span>
      <span class="dashboard-stage-chevron" aria-hidden="true">›</span>
    </summary>
    <div class="dashboard-stage-detail">${node.error && !node.calls.length ? `<p class="dashboard-alert">${esc(diagnosticText(node.error))}</p>` : ''}${details || '<p class="dashboard-muted">此阶段暂无调用或事件记录。</p>'}</div>
  </details>`;
}

function dashboardLifecycle(d) {
  const focused = d.lifecycle.find(node => node.status === 'running' || node.status === 'blocked');
  const attachedCalls = new Set(d.lifecycle.flatMap(step => step.calls.map(call => call.call_id)));
  const detachedCalls = d.calls.filter(call => !attachedCalls.has(call.call_id));
  const allOpen = d.lifecycle.length > 0 && d.lifecycle.every(node => state.expanded.has(`step:${node.step_id}`));
  const toggleBtn = d.lifecycle.length
    ? `<button type="button" class="dashboard-link" data-toggle-all-stages>${allOpen ? '全部收起' : '全部展开'}</button>`
    : '';
  return `<section class="dashboard-card dashboard-lifecycle">
    ${dashboardHeading('▤', '任务执行生命周期', `<div class="dashboard-lifecycle-actions">${toggleBtn}<span class="dashboard-badge ${d.stats.done ? 'is-good' : ''}">${d.stats.done} / ${d.stats.steps} 阶段完成</span></div>`)}
    <div class="dashboard-stages">${d.lifecycle.map(node => dashboardStage(node, node === focused)).join('') || '<p class="dashboard-empty">暂无执行阶段。</p>'}</div>
    ${detachedCalls.length ? `<details class="dashboard-inline-disclosure" data-section="calls" data-disclosure="section:calls" ${state.expanded.has('section:calls') ? 'open' : ''}><summary>未关联阶段的调用</summary>${detachedCalls.map(callHtml).join('')}</details>` : ''}
  </section>`;
}

function dashboardDecision(d) {
  const { decision, router, bindings, mode } = d.jev;
  const roles = [...new Set([...(decision?.selected ?? []), ...Object.keys(bindings ?? {})])];
  const alternateScores = Object.entries(decision?.scores ?? {}).filter(([role]) => !roles.includes(role));
  const result = decision ? '已决策' : mode === 'manual' ? '手动' : router ? statusLabel(router.status) : '等待决策';
  return `<section class="dashboard-card dashboard-decision">
    ${dashboardHeading('✦', 'JEV 决策', `<span class="dashboard-badge ${decision ? 'is-good' : ''}">${esc(result)}</span>`)}
    ${router ? `<dl class="dashboard-decision-facts"><dt>决策模型</dt><dd class="mono">${esc([router.provider, router.model].filter(Boolean).join(' / '))}</dd><dt>决策耗时</dt><dd class="mono">${esc(duration(router.elapsed_ms))}</dd></dl>` : ''}
    ${roles.length ? `<div class="dashboard-route-block"><h3>角色与模型路由</h3><ul class="dashboard-routes">${roles.map(role => {
      const step = d.lifecycle.find(node => node.role === role);
      const binding = bindings?.[role];
      const route = binding ? `${binding.provider} / ${binding.model}` : [step?.provider, step?.model].filter(Boolean).join(' / ') || (step?.kind === 'local' ? '本地 Runner' : '待分配');
      const score = decision?.scores?.[role];
      return `<li><span class="dashboard-route-role">${esc(roleLabel(role))}</span><span class="dashboard-route-value" title="${esc(route)}">${esc(route)}</span>${Number.isFinite(score) ? `<span class="dashboard-route-score" title="角色评分" aria-label="角色评分 ${score.toFixed(2)}">${score.toFixed(2)}</span>` : ''}</li>`;
    }).join('')}</ul></div>` : `<p class="dashboard-muted">${mode === 'manual' ? '此任务由手动工作流推进。' : '暂无角色与模型路由记录。'}</p>`}
    ${alternateScores.length ? `<details class="dashboard-inline-disclosure" data-section="scores" data-disclosure="section:scores" ${state.expanded.has('section:scores') ? 'open' : ''}><summary>其他角色评分</summary><dl class="dashboard-score-list">${alternateScores.map(([role, score]) => `<dt>${esc(roleLabel(role))}</dt><dd>${Number.isFinite(score) ? score.toFixed(2) : '—'}</dd>`).join('')}</dl></details>` : ''}
    ${decision?.adjustments?.length ? `<ul class="dashboard-adjustments" aria-label="决策调整">${decision.adjustments.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : ''}
  </section>`;
}

function dashboardWorker(d) {
  const { task, worker } = d;
  const hasExecuted = Boolean(d.calls?.length || d.lifecycle?.some(step => step.status !== 'waiting'));
  const status = worker.alive ? '进程在线' : !worker.automatic ? '手动执行' : worker.owner ? '进程离线'
    : task.status === 'done' ? '已完成释放'
      : ['failed', 'blocked'].includes(task.status) && hasExecuted ? '已释放队列'
        : hasExecuted ? '已执行过' : '尚未领取';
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
    ${worker.changes ? `<details class="dashboard-inline-disclosure" data-section="changes" data-disclosure="section:changes" ${state.expanded.has('section:changes') ? 'open' : ''}><summary>工作树变更</summary><pre class="block" data-scroll-key="section:changes">${esc(worker.changes)}</pre></details>` : ''}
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
  const savedScrolls = resetScroll ? null : snapshotDisclosures(detailEl, state.expanded);
  if (!state.selectedId) { detailEl.innerHTML = emptyDetail(); return; }
  const error = state.detailError;
  const warning = error ? `<div class="banner" role="status">${ICON_WARN}<div><h3>${state.detail ? '任务详情刷新失败' : '无法读取任务详情'}</h3>
    <p>${esc(error.status === 404 ? '找不到该任务。' : requestMessage(error))}</p><button class="outline-link" type="button" id="retry-detail">重试</button></div></div>` : '';
  const d = state.detail;
  if (!d) {
    detailEl.innerHTML = `<div class="detail-inner">${warning || '<div class="skeleton"><div class="bar short"></div><div class="bar tall"></div><div class="bar"></div><div class="bar tall"></div></div>'}</div>`;
  } else {
    const hasProblem = d.blocker || d.actions?.blocker || ['failed', 'blocked'].includes(d.task.status);
    detailEl.innerHTML = `<div class="detail-inner dashboard-detail-inner">
      ${warning}${d.task.status === 'queued' && !d.worker.availability?.online ? `<div class="environment-notice">${ICON_WARN}<div><strong>尚未检测到 Worker</strong><span> 任务已保存，可在健康台或环境页一键启动。</span></div><button type="button" class="outline-link" data-worker-action="start">立即启动 Worker</button></div>` : ''}
      ${hasProblem ? `<section aria-label="任务异常原因">${blockerHtml(d)}</section>` : ''}
      ${dashboardHero(d)}
      <div class="dashboard-columns dashboard-main">${dashboardLifecycle(d)}${dashboardDecision(d)}</div>
      ${reportHtml(d)}
      <div class="dashboard-columns dashboard-bottom">${dashboardWorker(d)}${dashboardEvents(d)}</div>
    </div>`;
    document.title = `${d.task.title} · AI Orchestrator`;
  }
  detailEl.scrollTop = resetScroll ? 0 : scroll;
  restoreScrollPositions(detailEl, savedScrolls);
  attachDetailEvents();
}

async function runTaskAction(button) {
  const id = state.selectedId;
  if (!id || state.taskActionPending) return;
  const action = button.dataset.taskAction;
  const call_id = button.dataset.callId;
  const body = call_id ? { action, call_id } : { action };
  if (action === 'retry_call') {
    const ok = await openConfirmDialog({
      title: '确认重试调用',
      message: '该调用的上游结果未知，重试可能产生重复计费，是否确认重试？',
      submitLabel: '确认重试',
      callId: call_id
    });
    if (!ok) return;
    body.user_authorization = ['RETRY', call_id].join(' ');
  } else if (action === 'cancel') {
    const ok = await openConfirmDialog({
      title: '确认取消任务',
      message: '取消后任务将标记为已取消，不会再被 Worker 领取执行。',
      submitLabel: '确认取消'
    });
    if (!ok) return;
  }
  state.taskActionPending = id;
  button.disabled = true;
  try {
    await api(`/api/tasks/${encodeURIComponent(id)}/actions`, { method: 'POST', body: JSON.stringify(body) });
    state.taskActionFeedback = { id, message: '已提交任务操作。' };
    showToast('已提交任务操作。', 'success');
  } catch (error) {
    const msg = requestMessage(error);
    state.taskActionFeedback = { id, message: msg };
    showToast(msg, 'error');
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
  detailEl.querySelectorAll('[data-task-action]').forEach(button => button.addEventListener('click', event => void runTaskAction(event.currentTarget)));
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
      state.expanded.add(`step:${button.dataset.eventStep}`);
      $('summary', stage).focus({ preventScroll: true });
      stage.scrollIntoView({ block: 'nearest' });
    });
  });
  detailEl.querySelector('[data-toggle-all-stages]')?.addEventListener('click', event => {
    const stages = [...detailEl.querySelectorAll('details[data-step]')];
    const allOpen = stages.length > 0 && stages.every(node => node.open);
    for (const stage of stages) {
      stage.open = !allOpen;
      const key = stage.dataset.disclosure;
      if (key) {
        if (!allOpen) state.expanded.add(key);
        else state.expanded.delete(key);
      }
    }
    event.currentTarget.textContent = allOpen ? '全部展开' : '全部收起';
  });
  detailEl.querySelectorAll('[data-worker-action]').forEach(button => {
    button.addEventListener('click', () => void controlWorker(button.dataset.workerAction));
  });
  detailEl.querySelectorAll('[data-copy]').forEach(button => {
    button.addEventListener('click', async () => {
      const value = button.dataset.copy;
      try {
        await navigator.clipboard.writeText(value);
        showToast('已复制任务编号。', 'success');
      } catch {
        showToast('复制失败，请手动选中任务编号。', 'error');
      }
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
  providersListEl.innerHTML = list.length ? list.map((provider, index) => {
    const modeInfo = provider.stream
      ? `流式 · 首字 ${Math.round((provider.first_token_timeout_ms ?? Math.max(provider.idle_timeout_ms ?? 45000, 90000)) / 1000)}s / 空闲 ${Math.round((provider.idle_timeout_ms ?? 45000) / 1000)}s`
      : `非流式 · ${Math.round((provider.request_timeout_ms ?? 180000) / 1000)}s`;
    return `
    <article class="provider-card">
      <div class="provider-card-head">
        <div class="provider-card-title"><h3>${esc(provider.label)}</h3><code>${esc(provider.id)}</code></div>
        <div class="settings-section-actions">
          <button class="outline-link" type="button" data-edit-provider="${index}" aria-label="编辑 ${esc(provider.label)}">编辑</button>
          <button class="outline-link" type="button" data-delete-provider="${index}" aria-label="删除 ${esc(provider.label)}">删除</button>
        </div>
      </div>
      <p class="provider-meta">${esc(providerPresets[provider.protocol]?.label ?? provider.protocol)} · ${provider.models.length} 个模型 · ${esc(modeInfo)} · ${provider.auth === 'none' ? '无认证' : provider.key_env ? `环境变量 ${esc(provider.key_env)}` : provider.has_api_key ? '已保存密钥' : '未配置密钥'}</p>
      <p class="provider-address">${esc(provider.base_url)}</p>
    </article>`;
  }).join('') : '<p class="overview-empty">还没有供应商。新增后，可在角色模型中选择对应模型。</p>';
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
  const urlHint = $('#provider-url-hint');
  let hintText = full ? '直接使用该地址，不追加路径。Gemini 可在路径中用 {model}。' : `自动追加 ${preset.path}`;
  let warnPath = false;
  if (!full && (protocol === 'openai_chat' || protocol === 'openai_responses')) {
    const rawUrl = $('#provider-base-url').value.trim();
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        if (!/\/v1(?:\/|$)/i.test(parsed.pathname)) {
          warnPath = true;
          hintText = `自动追加 ${preset.path}（建议确认：多数 OpenAI 兼容网关需要以 /v1 结尾，缺少 /v1 可能导致中转异常切渠道或超时）`;
        }
      } catch { /* Wait for valid URL input. */ }
    }
  }
  urlHint.textContent = hintText;
  urlHint.classList.toggle('field-hint-warn', warnPath);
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
  $('#provider-stream').checked = provider?.stream ?? false;
  $('#provider-first-token-timeout').value = (provider?.first_token_timeout_ms ?? Math.max(provider?.idle_timeout_ms ?? 45000, 90000)) / 1000;
  $('#provider-idle-timeout').value = (provider?.idle_timeout_ms ?? 45000) / 1000;
  $('#provider-request-timeout').value = (provider?.request_timeout_ms ?? 180000) / 1000;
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
    stream: $('#provider-stream').checked,
    first_token_timeout_ms: Number($('#provider-first-token-timeout').value) * 1000,
    idle_timeout_ms: Number($('#provider-idle-timeout').value) * 1000,
    request_timeout_ms: Number($('#provider-request-timeout').value) * 1000,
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
    showToast('供应商已保存。', 'success');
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

async function removeProvider(provider) {
  if (!provider || suppliers.busy || settings.busy) return;
  const ok = await openConfirmDialog({
    title: '删除供应商',
    message: `确定删除供应商「${provider.label}」（${provider.id}）吗？已保存的凭据也会一并移除。`,
    submitLabel: '确认删除'
  });
  if (!ok) return;
  const previousRevision = suppliers.data.revision;
  suppliers.busy = true;
  renderSettingsControls();
  setProviderFeedback(providersFeedbackEl, '正在删除供应商…');
  try {
    suppliers.data = await api(`/api/settings/providers/${encodeURIComponent(provider.id)}`, {
      method: 'DELETE', body: JSON.stringify({ revision: previousRevision })
    });
    renderProviders();
    if (router.data?.revision === previousRevision) router.data.revision = suppliers.data.revision;
    setProviderFeedback(providersFeedbackEl, '供应商已删除。', 'success');
    showToast('供应商已删除。', 'success');
    await loadSettings(true, { preserveDraft: true, expectedRevision: suppliers.data.revision });
  } catch (error) {
    setProviderFeedback(providersFeedbackEl, `无法删除供应商。${requestMessage(error)}`, 'error');
  } finally {
    suppliers.busy = false;
    renderSettingsControls();
  }
}

function bindProviders() {
  providerAddEl.addEventListener('click', () => openProviderEditor());
  providersReloadEl.addEventListener('click', () => void loadProviders(true));
  providersListEl.addEventListener('click', event => {
    const edit = event.target.closest('[data-edit-provider]');
    if (edit) { openProviderEditor(suppliers.data.providers[Number(edit.dataset.editProvider)]); return; }
    const remove = event.target.closest('[data-delete-provider]');
    if (remove) void removeProvider(suppliers.data.providers[Number(remove.dataset.deleteProvider)]);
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
  for (const selector of ['#provider-base-url', '#provider-protocol', '#provider-auth', '#provider-endpoint-mode', '#provider-key-env']) {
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
    <div class="setting-role-head"><h3>${esc(roleLabel(entry.role))}</h3><span class="setting-role-name mono">${esc(entry.role)}</span></div>
    <p class="setting-source">默认配置 <code>${esc(modelLabel(entry.base))}</code></p>
    <div class="setting-controls">
      <label class="field-label"><span>模型来源</span><select id="settings-choice-${index}" data-setting-source>
        <option value="base" ${selection === null ? 'selected' : ''}>使用默认配置</option>
        ${entry.direct ? `<option value="direct" ${selection?.kind === 'direct' ? 'selected' : ''}>角色专用连接 · ${esc(entry.direct.provider)}</option>` : ''}
        ${options.length ? `<optgroup label="目录模型">${options.join('')}</optgroup>` : ''}
      </select></label>
      ${entry.direct ? `<label class="field-label" data-direct-field ${selection?.kind === 'direct' ? '' : 'hidden'}><span>模型名称</span>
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
  settingsDirtyEl.className = `settings-dirty${settings.draft.size && !invalid ? ' is-dirty' : ''}`;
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
  const known = {
    invalid_input: '请求内容不符合要求。', invalid_settings: '设置内容不完整或格式不正确。',
    invalid_action: '任务操作内容无效，请刷新详情后重试。', not_found: '找不到该任务。',
    authorization_required: '请确认是否重试这一次上游调用。', invalid_retry: '当前调用已不处于可重试状态，请刷新详情。',
    invalid_transition: '请先解决页面显示的阻塞原因，再继续原任务。', stale_settings: '设置已被其他操作修改，请刷新后重试。',
    provider_unconfigured: '请先完成供应商配置。', probe_timeout: '连接测试超时。', probe_upstream: '供应商返回错误，请检查状态和权限。',
    probe_response: '供应商返回的数据格式无效。', probe_network: '无法连接供应商，请检查地址和网络。'
  };
  const serverText = /[\u3400-\u9fff]/u.test(error.serverMessage ?? '') ? ` ${error.serverMessage}` : '';
  return `${known[error.serverCode] ?? `请求失败（HTTP ${error.status}）。`}${serverText}`;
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
    showToast('决策设置已保存。', 'success');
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
  if (reload && !preserveDraft && settings.draft.size) {
    const confirmed = await openConfirmDialog({
      title: '重新加载模型设置',
      message: '重新加载成功后将清除当前未保存的角色更改，是否继续？',
      submitLabel: '继续加载'
    });
    if (!confirmed) return;
  }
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
    showToast('角色模型设置已保存。', 'success');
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

function workerControlMeta(worker) {
  const online = (worker?.online ?? 0) > 0;
  const managedRunning = Boolean(worker?.managed?.running || worker?.managed?.managed_running || worker?.instances?.some(item => item.managed));
  const stopping = Boolean(worker?.managed?.stopping);
  const busyInstance = worker?.instances?.find(item => item.current);
  const externalOnly = online && !managedRunning;
  const canStart = !online && !state.workerPending;
  const canStop = managedRunning && !stopping && !state.workerPending;
  return { online, managedRunning, stopping, busyInstance, externalOnly, canStart, canStop };
}

function renderTopbarWorker(worker = state.workerSummary) {
  if (!topbarWorkerEl || !topbarWorkerTextEl || !topbarWorkerBtnEl) return;
  if (!worker) {
    topbarWorkerEl.className = 'topbar-worker';
    topbarWorkerTextEl.textContent = 'Worker 读取中…';
    topbarWorkerBtnEl.textContent = '启动';
    topbarWorkerBtnEl.disabled = true;
    topbarWorkerBtnEl.dataset.workerAction = 'start';
    return;
  }
  const meta = workerControlMeta(worker);
  const tone = meta.busyInstance ? 'is-busy' : meta.online ? 'is-online' : 'is-offline';
  topbarWorkerEl.className = `topbar-worker ${tone}`;
  if (meta.stopping) {
    topbarWorkerTextEl.textContent = 'Worker 停止中…';
  } else if (meta.busyInstance?.current) {
    const cur = meta.busyInstance.current;
    const model = [cur.provider, cur.model].filter(Boolean).join('/');
    topbarWorkerTextEl.textContent = model ? `执行中 · ${model}` : `执行中 · ${cur.short_id}`;
  } else if (meta.online) {
    const pid = worker.instances?.[0]?.pid;
    topbarWorkerTextEl.textContent = pid ? `Worker 在线 · ${pid}` : 'Worker 在线';
  } else {
    topbarWorkerTextEl.textContent = 'Worker 已停止';
  }
  if (meta.externalOnly) {
    topbarWorkerBtnEl.textContent = '外部运行';
    topbarWorkerBtnEl.disabled = true;
    topbarWorkerBtnEl.title = '当前在线的是外部终端启动的 Worker，请在原终端停止';
    topbarWorkerBtnEl.dataset.workerAction = 'stop';
  } else if (meta.managedRunning) {
    topbarWorkerBtnEl.textContent = meta.stopping ? '停止中' : state.workerPending ? '处理中' : '停止';
    topbarWorkerBtnEl.disabled = !meta.canStop;
    topbarWorkerBtnEl.title = '停止 Web 托管的 Worker 进程';
    topbarWorkerBtnEl.dataset.workerAction = 'stop';
  } else {
    topbarWorkerBtnEl.textContent = state.workerPending ? '启动中' : '启动';
    topbarWorkerBtnEl.disabled = !meta.canStart;
    topbarWorkerBtnEl.title = '在后台启动 Worker 进程并开始领取任务';
    topbarWorkerBtnEl.dataset.workerAction = 'start';
  }
}

async function controlWorker(action) {
  if (state.workerPending || (action !== 'start' && action !== 'stop')) return;
  state.workerPending = true;
  renderTopbarWorker();
  if (state.route === 'health') renderHealth();
  if (state.route === 'environment') renderEnvironment();
  try {
    const result = await api(`/api/worker/${action}`, { method: 'POST', body: '{}' }, 12000);
    if (result.worker) {
      state.workerSummary = result.worker;
      if (state.health) state.health = { ...state.health, worker: result.worker };
    }
    showToast(result.message || (action === 'start' ? 'Worker 已启动。' : 'Worker 已停止。'), result.action === 'external_only' ? 'warning' : 'success');
  } catch (error) {
    showToast(requestMessage(error), 'error');
  } finally {
    state.workerPending = false;
    renderTopbarWorker();
    await refresh(true);
  }
}

function renderEnvironment() {
  const data = environment.data;
  const busy = environment.busy || data?.testing;
  const allButton = $('#environment-test-all');
  allButton.disabled = !data || busy || !data.targets.some(target => target.configured);
  allButton.textContent = busy ? '正在测试…' : '测试全部连接';
  $('#environment-feedback').textContent = environment.error ? `无法读取环境。${requestMessage(environment.error)}` : environment.feedback;
  if (!data) return;
  if (!state.uiInit.has('env:command')) {
    state.uiInit.add('env:command');
    if (data.worker.online === 0) state.uiExpanded.add('env:command');
  }
  const meta = workerControlMeta(data.worker);
  const envToggle = $('#environment-worker-toggle');
  if (envToggle) {
    if (meta.externalOnly) {
      envToggle.textContent = '外部运行中';
      envToggle.disabled = true;
      envToggle.title = '外部终端启动的 Worker 请在原终端停止';
    } else if (meta.managedRunning) {
      envToggle.textContent = meta.stopping ? '正在停止…' : state.workerPending ? '处理中…' : '停止 Worker';
      envToggle.disabled = !meta.canStop;
      envToggle.dataset.workerAction = 'stop';
      envToggle.className = 'outline-link';
    } else {
      envToggle.textContent = state.workerPending ? '正在启动…' : '启动 Worker';
      envToggle.disabled = !meta.canStart;
      envToggle.dataset.workerAction = 'start';
      envToggle.className = 'primary-button';
    }
  }
  const online = data.worker.online > 0;
  const configured = data.targets.filter(target => target.id === 'router' || target.id === 'analysis').every(target => target.configured);
  const failed = data.targets.some(target => ['router', 'analysis'].includes(target.id) && target.result?.status === 'failed');
  const summary = $('#environment-summary');
  summary.className = `environment-summary ${failed ? 'is-error' : online && configured ? 'is-ready' : 'is-waiting'}`;
  const heading = !online ? (data.worker.queued ? '自动任务正在等待 Worker' : '尚未检测到 Worker')
    : !configured ? '自动执行所需的基础模型配置不完整' : failed ? '基础模型连接测试有失败' : 'Worker 在线，基础模型已配置';
  const summaryIcon = failed ? ICON_WARN : online && configured ? ICON_CHECK : ICON_WARN;
  summary.innerHTML = `${summaryIcon}<div><strong>${heading}</strong>
    <span>${!online ? `${data.worker.queued} 个任务排队；可在上方直接启动 Worker。` : '模型可用性以最近测试结果为准，外部 Worker 进程的密钥环境可能与 Web 不同。'}</span></div>`;
  const workerBadge = $('#environment-worker-status');
  workerBadge.className = `pill ${online ? 'is-passed' : 'is-env-failed'}`;
  workerBadge.textContent = online ? `${data.worker.online} 个进程在线` : ({ not_seen: '未检测到', offline: '已停止', stale: '心跳过期或进程已退出' }[data.worker.state] || '离线');
  const workerSig = JSON.stringify([data.worker.online, data.worker.state, data.worker.instances.map(i => i.pid), data.worker.queued, data.worker.command]);
  const workerEl = $('#environment-worker');
  if (workerEl.dataset.content !== workerSig) {
    snapshotDisclosures(workerEl, state.uiExpanded);
    workerEl.innerHTML = `<dl class="environment-facts">
      <div><dt>最近心跳</dt><dd class="mono" data-heartbeat-time="${data.worker.last_seen ?? ''}">${esc(formatFull(data.worker.last_seen))}</dd></div>
      <div><dt>在线进程</dt><dd>${esc(data.worker.instances.map(instance => instance.pid).join('、') || '无')}</dd></div>
      <div><dt>等待领取</dt><dd><span class="${data.worker.queued ? 'is-queued-count' : ''}">${esc(data.worker.queued)} 个任务</span></dd></div>
    </dl>
    <details id="environment-command" class="environment-command-box" data-disclosure="env:command" ${state.uiExpanded.has('env:command') ? 'open' : ''}>
      <summary class="environment-command-summary">
        <span class="environment-command-title">${ICON_CHEVRON}<span>Worker 手动启动命令（外部终端）</span></span>
        <button type="button" id="environment-copy" class="outline-link">复制命令</button>
      </summary>
      <p class="environment-command-note">使用与当前页面相同的任务库；如果不想在 Web 托管运行，可复制此命令在独立终端启动。</p>
      <pre class="code-block"><code>${esc(data.worker.command)}</code></pre>
    </details>`;
    workerEl.dataset.content = workerSig;
  } else {
    const hb = workerEl.querySelector('[data-heartbeat-time]');
    if (hb) {
      hb.dataset.heartbeatTime = String(data.worker.last_seen ?? '');
      hb.textContent = formatFull(data.worker.last_seen);
    }
  }
  const rows = data.targets.map(target => {
    const result = target.result;
    const status = !target.configured ? '未配置' : result?.status === 'passed' ? '最近测试通过' : result?.status === 'failed' ? '测试失败' : result?.status === 'running' ? '正在测试' : '已配置 · 未测试';
    const tone = !target.configured ? 'is-unconfigured' : result?.status === 'failed' ? 'is-env-failed' : result?.status === 'passed' ? 'is-passed' : result?.status === 'running' ? 'is-testing' : 'is-untested';
    const subMessage = result?.status === 'failed' ? result.message : result?.status === 'running' ? result.message : target.message;
    const sharedText = result?.shared_with?.length ? `与 ${result.shared_with.map(id => roleLabel(id)).join('、')} 共用结果` : '';
    const testMeta = !result ? '—' : result.elapsed_ms === null ? '正在测试' : duration(result.elapsed_ms);
    return `<tr><th scope="row">${esc(target.id === 'router' ? 'JEV 决策' : ROLE_LABELS[target.id])}</th>
      <td data-label="供应商" class="mono">${esc(target.provider || '—')}</td>
      <td data-label="模型" class="mono">${esc(target.model || '—')}</td>
      <td data-label="状态"><span class="pill ${tone}">${esc(status)}</span><small>${esc(subMessage)}</small></td>
      <td data-label="最近测试"><span class="mono">${esc(testMeta)}</span><small>${esc(sharedText || (result?.checked_at ? formatFull(result.checked_at) : ''))}</small></td>
      <td><button type="button" class="outline-link" data-environment-test="${target.id}" ${!target.configured || busy ? 'disabled' : ''}>${result?.status === 'failed' ? '重试' : '测试'}</button></td></tr>`;
  }).join('');
  const connections = $('#environment-connections');
  const table = `<table class="environment-table"><thead><tr><th>角色</th><th>供应商</th><th>模型</th><th>状态</th><th>最近测试</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table>`;
  if (connections.dataset.content !== table) { connections.innerHTML = table; connections.dataset.content = table; }
  $('#environment-runtime').innerHTML = `<div><dt>Web Node</dt><dd class="mono">${esc(data.runtime.node_version)}</dd></div><div><dt>任务库</dt><dd class="mono">${esc(data.runtime.store)}</dd></div><div><dt>最近检查</dt><dd class="mono">${esc(formatFull(data.checked_at))}</dd></div>`;
}

async function loadEnvironment() {
  if (environment.request) return environment.request;
  environment.request = (async () => {
    try {
      environment.data = await api('/api/environment');
      if (environment.data?.worker) {
        state.workerSummary = { ...(state.workerSummary ?? {}), ...environment.data.worker };
        renderTopbarWorker();
      }
      environment.error = null;
      environment.lastSync = Date.now();
    } catch (error) { environment.error = error; }
    finally { environment.request = null; if (state.route === 'environment') renderEnvironment(); updateSync(); }
  })();
  return environment.request;
}

async function testEnvironment(targets) {
  if (environment.busy || environment.data?.testing) return;
  environment.busy = true;
  environment.feedback = '正在测试连接…';
  renderEnvironment();
  const poll = setInterval(() => void loadEnvironment(), 1000);
  try {
    environment.data = await api('/api/environment/test', { method: 'POST', body: JSON.stringify({ targets }) }, 70000);
    environment.feedback = '连接检查已完成。';
    showToast('连接检查已完成。', 'success');
  } catch (error) {
    const msg = requestMessage(error);
    environment.feedback = msg;
    showToast(msg, 'error');
  } finally {
    clearInterval(poll);
    environment.busy = false;
    await loadEnvironment();
    if (state.route === 'environment') renderEnvironment();
  }
}

function renderWorkerConsole(worker) {
  const pillEl = $('#health-worker-pill');
  const sourceEl = $('#health-worker-source');
  const toggleBtn = $('#health-worker-toggle');
  const metaEl = $('#health-worker-meta');
  const instancesEl = $('#health-worker-instances');
  const queueCountEl = $('#health-queue-count');
  const queueEl = $('#health-worker-queue');
  const roleModelsEl = $('#health-role-models');
  const feedEl = $('#health-worker-feed');
  const logsWrapEl = $('#health-worker-logs');

  if (!worker) {
    pillEl.className = 'pill is-unconfigured';
    pillEl.textContent = '读取中';
    sourceEl.hidden = true;
    toggleBtn.disabled = true;
    return;
  }

  const meta = workerControlMeta(worker);
  pillEl.className = `pill ${meta.busyInstance ? 'is-running' : meta.online ? 'is-passed' : 'is-env-failed'}`;
  pillEl.textContent = meta.stopping ? '停止中' : meta.busyInstance ? '执行中' : meta.online ? `${worker.online} 个进程在线` : ({ not_seen: '未启动', offline: '已停止', stale: '心跳过期' }[worker.state] || '已停止');

  sourceEl.hidden = !meta.online;
  if (meta.online) {
    sourceEl.textContent = meta.managedRunning ? 'Web 托管进程' : '外部终端进程';
  }

  if (meta.externalOnly) {
    toggleBtn.textContent = '外部运行中';
    toggleBtn.disabled = true;
    toggleBtn.className = 'outline-link';
    toggleBtn.title = '当前在线的是外部终端启动的 Worker，请在原终端停止';
  } else if (meta.managedRunning) {
    toggleBtn.textContent = meta.stopping ? '正在停止…' : state.workerPending ? '处理中…' : '停止 Worker';
    toggleBtn.disabled = !meta.canStop;
    toggleBtn.className = 'outline-link';
    toggleBtn.dataset.workerAction = 'stop';
    toggleBtn.title = '停止当前 Web 托管的 Worker';
  } else {
    toggleBtn.textContent = state.workerPending ? '正在启动…' : '启动 Worker';
    toggleBtn.disabled = !meta.canStart;
    toggleBtn.className = 'primary-button';
    toggleBtn.dataset.workerAction = 'start';
    toggleBtn.title = '由 Web 启动后台 Worker 开始领取任务';
  }

  metaEl.textContent = worker.last_seen ? `最近心跳 ${formatFull(worker.last_seen)}` : '尚无心跳记录';

  const instanceSig = JSON.stringify([worker.online, meta.managedRunning, meta.stopping, worker.instances.map(i => ({ ...i, heartbeat_at: 0 })), worker.managed?.last_exit, state.workerPending]);
  if (instancesEl.dataset.sig !== instanceSig) {
    instancesEl.dataset.sig = instanceSig;
    if (worker.instances?.length) {
      instancesEl.innerHTML = worker.instances.map(instance => {
        const cur = instance.current;
        const activity = ACTIVITY_LABELS[instance.activity_state] ?? '运行中';
        const activityClass = instance.activity_state === 'idle' ? 'is-waiting' : 'is-running';
        const modelText = cur ? ([cur.provider, cur.model].filter(Boolean).join(' / ') || (cur.kind === 'local' ? '本地 Runner' : '解析中…')) : '等待任务分配';
        const start = cur?.call_started || cur?.claimed_at;
        return `<div class="worker-instance-card ${cur ? 'is-busy' : ''}">
          <div class="worker-instance-top">
            <div class="worker-instance-id">
              <strong>PID ${esc(instance.pid)}</strong>
              <span class="tag">${instance.managed ? 'Web 托管' : '外部进程'}</span>
              <span class="pill ${activityClass}">${esc(activity)}</span>
            </div>
            <div class="worker-instance-meta">
              <span>${esc(instance.node_version)}</span>
              <span>启动于 ${esc(clockTime(instance.started_at))}</span>
            </div>
          </div>
          ${cur ? `<div class="worker-instance-live">
            <div class="worker-live-task">
              <a href="${taskHref(cur.task_id)}" title="${esc(cur.title)}">${esc(cur.title)}</a>
              <span class="mono">${esc(cur.step_label || '')}</span>
            </div>
            <div class="worker-live-grid">
              <div><span>当前角色 / 阶段</span><strong>${esc(cur.role ? roleLabel(cur.role) : '—')} · ${esc(phaseLabel(cur.phase))}</strong></div>
              <div><span>当前调用模型</span><strong class="mono" title="${esc(modelText)}">${esc(modelText)}</strong></div>
              <div><span>本步耗时</span><strong class="mono" ${start ? `data-elapsed-start="${start}"` : ''}>${elapsedClock(start, state.now)}</strong></div>
            </div>
          </div>` : '<p class="worker-idle-note">正在轮询本机 SQLite 队列（每 500ms 检查一次），新提交的自动任务将由该进程立即领取。</p>'}
        </div>`;
      }).join('');
    } else {
      const exitText = worker.managed?.last_exit
        ? `上次退出于 ${formatFull(worker.managed.last_exit.at)}（code=${worker.managed.last_exit.code ?? 'null'}）。`
        : '点击右侧或下方按钮即可由 Web 托管拉起 Worker。';
      instancesEl.innerHTML = `<div class="worker-offline-box">
        <div class="worker-offline-copy">
          <strong>当前没有在线的 Worker 进程</strong>
          <span>${esc(exitText)}</span>
        </div>
        <button type="button" class="primary-button" data-worker-action="start" ${state.workerPending ? 'disabled' : ''}>${state.workerPending ? '正在启动…' : '立即启动 Worker'}</button>
      </div>`;
    }
  }

  queueCountEl.textContent = `${worker.queued_count ?? 0} 个排队`;
  const queueSig = JSON.stringify(worker.queued_tasks ?? []);
  if (queueEl.dataset.sig !== queueSig) {
    queueEl.dataset.sig = queueSig;
    queueEl.innerHTML = worker.queued_tasks?.length
      ? worker.queued_tasks.map(item => `<a class="worker-queue-item" href="${taskHref(item.task_id)}">
          <strong title="${esc(item.title)}">${esc(item.title)}</strong>
          <span>${item.next_retry_at ? `等待重试 · ${clockTime(item.next_retry_at)}` : '等待领取'}</span>
        </a>`).join('')
      : '<div class="worker-queue-empty">队列空闲，暂无等待领取的自动任务。</div>';
  }

  const rolesSig = JSON.stringify(worker.role_models ?? []);
  if (roleModelsEl.dataset.sig !== rolesSig) {
    roleModelsEl.dataset.sig = rolesSig;
    roleModelsEl.innerHTML = (worker.role_models ?? []).map(item => {
      const model = [item.provider, item.model].filter(Boolean).join(' / ') || '未配置';
      return `<div class="role-model-chip ${item.configured ? '' : 'is-missing'}">
        <div class="role-model-top"><strong>${esc(roleLabel(item.role))}</strong><span class="role-model-state">${item.configured ? '就绪' : '缺配置'}</span></div>
        <div class="role-model-val" title="${esc(model)}">${esc(model)}</div>
      </div>`;
    }).join('');
  }

  const feedSig = JSON.stringify(worker.feed ?? []);
  if (feedEl.dataset.sig !== feedSig) {
    feedEl.dataset.sig = feedSig;
    if (!worker.feed?.length) {
      feedEl.innerHTML = '<p class="overview-empty">暂无 Worker 领取或执行记录。</p>';
    } else {
      feedEl.innerHTML = `<ol class="worker-feed-list">${worker.feed.map(entry => {
        const modelTag = [entry.provider, entry.model].filter(Boolean).join(' / ');
        const tone = entry.kind === 'worker_started' || entry.kind === 'worker_stopped' || entry.kind === 'task_claimed' ? entry.kind : (entry.status || 'info');
        const elapsedText = entry.elapsed_ms != null ? duration(entry.elapsed_ms) : entry.status === 'running' ? (entry.progress_state === 'streaming' ? '生成中' : '等待响应') : '';
        return `<li class="worker-feed-item is-${esc(tone)}">
          <span class="worker-feed-dot" aria-hidden="true"></span>
          <div class="worker-feed-content">
            <div class="worker-feed-top">
              <span class="worker-feed-title">
                ${entry.role ? roleBadge(entry.role) : ''}
                <strong>${esc(entry.summary)}</strong>
              </span>
              <span class="worker-feed-time" title="${esc(formatFull(entry.time))}">${esc(clockTime(entry.time))}</span>
            </div>
            <div class="worker-feed-meta">
              ${entry.task_id ? `<a class="worker-feed-task" href="${taskHref(entry.task_id)}" title="${esc(entry.task_title || entry.task_id)}">${esc(entry.task_title || entry.task_id.slice(0, 8))}</a>` : ''}
              ${modelTag ? `<span class="mono">${esc(modelTag)}</span>` : ''}
              ${elapsedText ? `<span>${esc(elapsedText)}</span>` : ''}
            </div>
          </div>
        </li>`;
      }).join('')}</ol>`;
    }
  }

  const logs = worker.managed?.logs ?? [];
  const logsSig = JSON.stringify(logs);
  if (logsWrapEl.dataset.sig !== logsSig) {
    const scrolls = snapshotDisclosures(logsWrapEl, state.uiExpanded);
    logsWrapEl.dataset.sig = logsSig;
    const text = logs.length
      ? logs.map(item => `[${clockTime(item.time)}] [${item.stream}] ${item.text}`).join('\n')
      : 'Web 托管 Worker 启动后会在这里实时显示标准输出与生命周期日志。';
    logsWrapEl.innerHTML = `<details class="worker-logs-details" data-disclosure="health:worker-logs" ${state.uiExpanded.has('health:worker-logs') ? 'open' : ''}>
      <summary>${ICON_CHEVRON}<span>Worker 运行日志（${logs.length} 条）</span></summary>
      <pre class="code-block worker-logs-pre" data-scroll-key="health:worker-logs">${esc(text)}</pre>
    </details>`;
    restoreScrollPositions(logsWrapEl, scrolls);
  }
}

function renderHealth() {
  const data = state.health;
  const error = state.healthError;
  const kind = error || data?.ok === false ? 'error' : data ? 'ok' : 'pending';
  const message = error ? '本机监控连接异常' : data?.ok === false ? '本机监控异常' : data ? '本机监控已连接' : '正在连接本机监控…';
  healthServiceEl.className = `health-service is-${kind}`;
  healthServiceEl.innerHTML = `<span class="health-dot"></span><strong>${message}</strong>${data?.now ? `<small>${error ? '上次检查' : '同步时间'} ${esc(formatFull(data.now))}</small>` : ''}`;

  renderWorkerConsole(data?.worker ?? state.workerSummary);
  renderTopbarWorker(data?.worker ?? state.workerSummary);

  const countsSig = JSON.stringify([data?.counts?.active, data?.counts?.done, data?.counts?.failed, data?.counts?.blocked]);
  if (healthCountsEl.dataset.sig !== countsSig) {
    healthCountsEl.dataset.sig = countsSig;
    healthCountsEl.innerHTML = FILTERS.slice(1).map(({ key, label }) => `
      <a class="health-card is-${key}" href="#/tasks?status=${key}">
        <span>${label}</span><strong>${esc(data?.counts?.[key] ?? '—')}</strong><small>查看任务 <span aria-hidden="true">→</span></small>
      </a>`).join('');
  }

  const exceptions = data?.exceptions;
  const exSig = JSON.stringify([error?.message, Boolean(data), exceptions?.map(t => [t.id, t.status, t.updated, t.blocker?.code])]);
  if (healthExceptionsEl.dataset.sig !== exSig) {
    healthExceptionsEl.dataset.sig = exSig;
    if (!exceptions?.length) {
      const msg = error ? requestMessage(error) : data ? '最近没有阻塞或失败的任务。' : '正在读取最近异常…';
      healthExceptionsEl.innerHTML = `<p class="overview-empty">${esc(msg)}</p>`;
    } else {
      healthExceptionsEl.innerHTML = `<ul class="exception-list">${exceptions.map(task => `
        <li><a class="exception-row" href="${taskHref(task.id)}">
          ${pill(task.status)}
          <span class="exception-copy"><strong>${esc(task.title || task.short_id || task.id)}</strong><span>${esc(taskProblem(task.blocker)[0])}</span></span>
          <span class="exception-time" data-relative-time="${task.updated || ''}" title="${esc(formatFull(task.updated))}">${esc(relative(task.updated))}</span>
          <span class="exception-arrow" aria-hidden="true">→</span>
        </a></li>`).join('')}</ul>`;
    }
  }

  const recent = data?.recent_tasks;
  const recentSig = JSON.stringify([Boolean(data), recent?.map(t => [t.id, t.status, t.steps_done, t.steps_total, t.provider, t.model, t.updated])]);
  if (healthRecentTasksEl && healthRecentTasksEl.dataset.sig !== recentSig) {
    healthRecentTasksEl.dataset.sig = recentSig;
    if (!recent?.length) {
      healthRecentTasksEl.innerHTML = `<p class="overview-empty">${data ? '暂无任务记录。' : '正在读取最近任务…'}</p>`;
    } else {
      healthRecentTasksEl.innerHTML = `<ul class="exception-list">${recent.map(task => {
        const model = [task.provider, task.model].filter(Boolean).join(' / ') || '尚无模型';
        return `<li><a class="recent-task-row" href="${taskHref(task.id)}">
          ${pill(task.status)}
          <span class="recent-task-copy"><strong title="${esc(task.title)}">${esc(task.title || task.short_id || task.id)}</strong><span class="recent-task-meta">${task.steps_done} / ${task.steps_total} 阶段 · ${esc(model)}</span></span>
          <span class="exception-time" data-relative-time="${task.updated || ''}" title="${esc(formatFull(task.updated))}">${esc(relative(task.updated))}</span>
          <span class="exception-arrow" aria-hidden="true">→</span>
        </a></li>`;
      }).join('')}</ul>`;
    }
  }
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
  return { page: path === '/environment' ? 'environment' : path === '/settings' ? 'settings' : path === '/health' ? 'health' : 'tasks', id: null, filter: 'all' };
}

function applyHash() {
  const next = parseHashRoute();
  state.route = next.page;
  healthView.hidden = next.page !== 'health';
  tasksView.hidden = next.page !== 'tasks';
  settingsView.hidden = next.page !== 'settings';
  environmentView.hidden = next.page !== 'environment';
  const showTasks = next.page === 'tasks';
  document.body.classList.toggle('is-task-view', showTasks);
  monitorActions.hidden = next.page === 'settings';
  document.querySelectorAll('[data-page]').forEach(link => {
    if (link.dataset.page === next.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.title = `${next.page === 'environment' ? '环境检查' : next.page === 'health' ? '运行健康' : next.page === 'settings' ? '模型设置' : '任务'} · AI Orchestrator`;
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
  state.expanded = new Set(['section:request']);
  const focusSteps = detail.lifecycle.filter(node => ['running', 'blocked', 'failed'].includes(node.status));
  if (focusSteps.length) {
    for (const node of focusSteps) state.expanded.add(`step:${node.step_id}`);
  } else if (detail.lifecycle.length) {
    state.expanded.add(`step:${detail.lifecycle.at(-1).step_id}`);
  }
}

function stableDetailPayload(detail) {
  const { generated_at, ...content } = detail;
  if (content.worker?.availability) {
    const { last_seen, instances, ...availRest } = content.worker.availability;
    content.worker = {
      ...content.worker,
      availability: {
        ...availRest,
        instances: Array.isArray(instances)
          ? instances.map(({ heartbeat_at, ...item }) => item)
          : instances
      }
    };
  }
  return content;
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
        if (typeof body?.error?.code === 'string') error.serverCode = body.error.code;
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
let workerSummaryRequest;

async function loadWorkerSummary() {
  if (workerSummaryRequest) return workerSummaryRequest;
  workerSummaryRequest = (async () => {
    try {
      state.workerSummary = await api('/api/worker');
      renderTopbarWorker();
    } catch { /* Non-fatal background refresh. */ }
    finally { workerSummaryRequest = null; }
  })();
  return workerSummaryRequest;
}

async function loadDetail(id) {
  if (!id || detailRequest?.id === id) return;
  const request = { id };
  detailRequest = request;
  try {
    const detail = await api(`/api/tasks/${encodeURIComponent(id)}`);
    if (detailRequest !== request) return;
    const content = stableDetailPayload(detail);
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
    if (state.health?.worker) state.workerSummary = state.health.worker;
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
    if (force) await Promise.all([loadSettings(), loadProviders(), loadRouter(), loadWorkerSummary()]);
    return;
  }
  if ((!state.auto || document.hidden) && !force) return;
  if (state.route === 'environment') await loadEnvironment();
  else if (state.route === 'health') await loadHealth();
  else await Promise.all([loadTasks(), loadDetail(state.selectedId), loadWorkerSummary()]);
}

function updateSync() {
  state.now = Date.now();
  const health = state.route === 'health';
  const error = state.route === 'environment' ? environment.error : health ? state.healthError || state.health?.ok === false : state.taskError;
  const lastSync = state.route === 'environment' ? environment.lastSync : health ? state.lastHealthSync : state.lastTasksSync;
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
  document.querySelectorAll('[data-elapsed-start]').forEach(element => {
    element.textContent = elapsedClock(Number(element.dataset.elapsedStart), state.now);
  });
  document.querySelectorAll('[data-relative-time]').forEach(element => {
    const value = Number(element.dataset.relativeTime);
    if (value > 0) element.textContent = relative(value);
  });
}

function applyTheme(theme) {
  const value = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = value;
  const next = value === 'dark' ? '切换浅色主题' : '切换深色主题';
  themeToggle.innerHTML = value === 'dark' ? ICON_MOON : ICON_SUN;
  themeToggle.setAttribute('aria-label', next);
  themeToggle.title = next;
}

function bind() {
  document.addEventListener('toggle', event => {
    const node = event.target;
    if (!(node instanceof HTMLDetailsElement)) return;
    const key = node.dataset.disclosure;
    if (!key) return;
    const set = detailEl.contains(node) ? state.expanded : state.uiExpanded;
    if (node.open) set.add(key);
    else set.delete(key);
  }, true);
  topbarWorkerBtnEl?.addEventListener('click', () => void controlWorker(topbarWorkerBtnEl.dataset.workerAction));
  healthView.addEventListener('click', event => {
    const btn = event.target.closest('[data-worker-action]');
    if (btn) void controlWorker(btn.dataset.workerAction);
  });
  $('#environment-reload').addEventListener('click', () => void loadEnvironment());
  $('#environment-test-all').addEventListener('click', async () => {
    const targets = environment.data?.targets.filter(target => target.configured).map(target => target.id) ?? [];
    if (!targets.length) return;
    const ok = await openConfirmDialog({
      title: '测试全部连接',
      message: `将依次测试 ${targets.length} 个已配置角色的连接，可能消耗额度。`,
      submitLabel: '开始测试'
    });
    if (ok) void testEnvironment(targets);
  });
  environmentView.addEventListener('click', async event => {
    const workerBtn = event.target.closest('[data-worker-action]');
    if (workerBtn) { void controlWorker(workerBtn.dataset.workerAction); return; }
    const test = event.target.closest('[data-environment-test]');
    if (test) { void testEnvironment([test.dataset.environmentTest]); return; }
    const copyBtn = event.target.closest('#environment-copy');
    if (!copyBtn) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(environment.data.worker.command);
      environment.feedback = '已复制 Worker 启动命令。';
      showToast('已复制 Worker 启动命令。', 'success');
    } catch {
      environment.feedback = '复制失败，请选中下方命令。';
      showToast('复制失败，请手动选中命令。', 'error');
    }
    $('#environment-feedback').textContent = environment.feedback;
  });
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
