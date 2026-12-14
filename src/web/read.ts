import type { DatabaseSync } from 'node:sqlite';
import { checkRouter, rolesInOrder } from '../auto-config.js';
import { resolveProfile } from '../catalog.js';
import { transaction } from '../database.js';
import { providerAuth } from '../model-endpoint.js';
import { effectiveStatus } from '../tasks.js';
import { taskActionState, taskChildren, taskRelation } from '../task-graph.js';
import type { Role } from '../contract.js';
import { workerStatus } from '../worker-status.js';
import type { WorkerControlState } from './worker-controller.js';

type DbRow = Record<string, unknown>;
type CallParams = Parameters<typeof effectiveStatus>[0];

const roleByPhase: Record<string, Role> = {
  analysis: 'analysis', development: 'development', apply_patch: 'development',
  testing: 'testing', run_tests: 'testing', documentation: 'documentation', write_docs: 'documentation', review: 'review'
};
const statuses = ['queued', 'running', 'blocked', 'failed', 'done', 'open', 'retry_waiting', 'waiting_on_child'] as const;
type TaskStatus = typeof statuses[number];

const asText = (value: unknown) => value === null || value === undefined ? '' : String(value);
const asNumber = (value: unknown) => typeof value === 'number' ? value : Number(value ?? 0);
const clip = (value: unknown, max: number) => {
  const text = asText(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};
const parseJson = (value: unknown): unknown => {
  if (typeof value !== 'string' || !value) return null;
  try { return JSON.parse(value); } catch { return null; }
};
const parseTime = (value: unknown): number | null => {
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isFinite(parsed) ? parsed : null;
};
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function providerOf(endpoint: string) {
  if (endpoint.startsWith('opencode-')) return endpoint.split('/')[0] ?? endpoint;
  const cut = endpoint.indexOf('/');
  return cut > 0 ? endpoint.slice(0, cut) : endpoint.split(':')[0] || endpoint;
}

function callStatus(call: DbRow) {
  return effectiveStatus(call as unknown as CallParams);
}

function viewCall(call: DbRow, retriedIds: Set<string>) {
  const status = callStatus(call);
  const usage = parseJson(call.usage);
  const diagnostic = parseJson(call.diagnostic);
  const id = asText(call.id);
  return {
    call_id: id,
    role: asText(call.role),
    status,
    attempt_no: asNumber(call.attempt_no),
    retry_of_call_id: call.retry_of_call_id ? asText(call.retry_of_call_id) : null,
    endpoint: asText(call.endpoint),
    provider: providerOf(asText(call.endpoint)),
    model: asText(call.model),
    started: asNumber(call.started),
    elapsed_ms: call.elapsed_ms === null || call.elapsed_ms === undefined ? null : asNumber(call.elapsed_ms),
    goal: clip(call.summary, 300),
    result: call.result ? clip(call.result, 2000) : null,
    usage: isObject(usage) ? usage : null,
    stream: call.progress_state === 'waiting' || call.progress_state === 'streaming',
    first_token_ms: isObject(usage) && typeof usage.first_token_ms === 'number' ? usage.first_token_ms : null,
    progress_state: call.progress_state === 'waiting' || call.progress_state === 'streaming' ? call.progress_state : null,
    last_progress_at: call.last_progress_at === null || call.last_progress_at === undefined ? null : asNumber(call.last_progress_at),
    diagnostic: isObject(diagnostic) ? {
      code: asText(diagnostic.code),
      message: clip(diagnostic.message, 500),
      ...(typeof diagnostic.http_status === 'number' ? { http_status: diagnostic.http_status } : {}),
      ...(typeof diagnostic.hint === 'string' ? { hint: diagnostic.hint } : {}),
      ...(typeof diagnostic.rule === 'string' ? { rule: diagnostic.rule } : {})
    } : null,
    retryable: status === 'unknown' && !retriedIds.has(id)
  };
}

function viewEvent(event: DbRow) {
  const result = parseJson(event.result);
  const execution = isObject(result) && isObject(result.execution) ? result.execution : null;
  const evidence = Array.isArray(parseJson(event.evidence)) ? parseJson(event.evidence) as unknown[] : [];
  return {
    event_id: asText(event.id),
    step_id: asText(event.step_id),
    category: asText(event.category),
    summary: clip(event.summary, 2000),
    evidence: evidence.slice(0, 8).map(item => clip(item, 800)),
    execution: execution ? {
      command: clip(execution.command, 500),
      exit_code: asNumber(execution.exit_code),
      summary: clip(execution.summary, 800)
    } : null,
    created: parseTime(event.created)
  };
}

function stepStatus(step: DbRow, calls: DbRow[], taskTerminal?: 'failed' | 'blocked') {
  const latest = calls.at(-1);
  if (latest) {
    const status = callStatus(latest);
    if (status === 'running') return 'running';
    if (status === 'unknown') return 'blocked';
  }
  if (asText(step.status) === 'done') return 'done';
  if (asText(step.status) === 'claimed') return taskTerminal ?? 'running';
  return 'waiting';
}

function buildTimeline(steps: DbRow[], calls: DbRow[], events: DbRow[], taskTerminal?: 'failed' | 'blocked') {
  const retriedIds = new Set(calls.map(c => c.retry_of_call_id).filter(Boolean).map(asText));
  const callsByStep = new Map<string, DbRow[]>();
  for (const call of calls) {
    const key = asText(call.step_id);
    const list = callsByStep.get(key) ?? [];
    list.push(call);
    callsByStep.set(key, list);
  }
  const eventsByStep = new Map<string, DbRow[]>();
  for (const event of events) {
    const key = asText(event.step_id);
    const list = eventsByStep.get(key) ?? [];
    list.push(event);
    eventsByStep.set(key, list);
  }
  return steps.map((step, index) => {
    const id = asText(step.id);
    const phase = step.phase === null || step.phase === undefined ? null : asText(step.phase);
    const kind = asText(step.kind);
    const rawCalls = (callsByStep.get(id) ?? []).slice().sort((a, b) =>
      asNumber(a.attempt_no) - asNumber(b.attempt_no) || asText(a.id).localeCompare(asText(b.id)));
    const rawEvents = (eventsByStep.get(id) ?? []).slice().sort((a, b) =>
      (parseTime(a.created) ?? 0) - (parseTime(b.created) ?? 0));
    const calls = rawCalls.map(c => viewCall(c, retriedIds));
    const events = rawEvents.map(viewEvent);
    const assignment = parseJson(step.assignment);
    const binding = isObject(assignment) && typeof assignment.provider === 'string' && typeof assignment.model === 'string'
      ? { provider: assignment.provider, model: assignment.model,
        ...(typeof assignment.reasoning_effort === 'string' ? { reasoning_effort: assignment.reasoning_effort } : {}) }
      : null;
    const latest = calls.at(-1) ?? null;
    const role = phase === 'router' ? 'router' : (phase && roleByPhase[phase]) || latest?.role || null;
    const starts = calls.map(call => call.started).filter(start => start > 0);
    const started = starts.length ? Math.min(...starts) : null;
    const finished = [
      ...calls.filter(call => call.started > 0 && call.elapsed_ms !== null).map(call => call.started + (call.elapsed_ms ?? 0)),
      ...events.map(event => event.created ?? 0).filter(time => time > 0)
    ];
    const ended = finished.length ? Math.max(...finished) : null;
    const status = stepStatus(step, rawCalls, taskTerminal);
    const error = latest?.status === 'unknown' ? latest.diagnostic : null;
    const seq = asNumber(step.seq);
    return {
      step_id: id,
      seq,
      label: `step-${String(seq).padStart(3, '0')}`,
      description: clip(step.description, 500),
      kind,
      phase,
      role,
      status,
      provider: binding?.provider ?? latest?.provider ?? null,
      model: binding?.model ?? latest?.model ?? null,
      reasoning_effort: binding?.reasoning_effort ?? null,
      started,
      ended,
      duration_ms: started !== null && ended !== null ? Math.max(0, ended - started) : null,
      retries: calls.filter(call => call.retry_of_call_id).length,
      calls,
      events,
      error,
      prev_step_id: index > 0 ? asText(steps[index - 1]!.id) : null,
      next_step_id: index + 1 < steps.length ? asText(steps[index + 1]!.id) : null
    };
  });
}

function taskStatus(task: DbRow, calls: DbRow[]) {
  const automatic = task.auto_status ? asText(task.auto_status) as TaskStatus : null;
  if (automatic) return automatic;
  if (asNumber(task.closed) === 1) return 'done';
  const latestByStep = new Map<unknown, DbRow>();
  for (const call of calls) {
    const latest = latestByStep.get(call.step_id);
    if (!latest || asNumber(call.attempt_no) > asNumber(latest.attempt_no)) latestByStep.set(call.step_id, call);
  }
  const latestStatuses = [...latestByStep.values()].map(callStatus);
  if (latestStatuses.includes('unknown')) return 'blocked';
  if (latestStatuses.includes('running')) return 'running';
  return 'open';
}

function workerAlive(owner: unknown) {
  const pid = asNumber(owner);
  if (!pid) return null;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

function blockerView(value: unknown) {
  const blocker = parseJson(value);
  if (!isObject(blocker)) return null;
  const issues = Array.isArray(blocker.issues) ? blocker.issues.filter(isObject).slice(0, 10).map(issue => ({
    path: clip(issue.path, 500),
    field: clip(issue.field, 200),
    message: clip(issue.message, 500),
    ...(typeof issue.role === 'string' ? { role: issue.role } : {})
  })) : [];
  return {
    code: asText(blocker.code),
    message: clip(blocker.message, 500),
    ...(typeof blocker.call_id === 'string' ? { call_id: blocker.call_id } : {}),
    ...(typeof blocker.retryable === 'boolean' ? { retryable: blocker.retryable } : {}),
    ...(issues.length ? { issues } : {}),
    ...(typeof blocker.command === 'string' ? { command: clip(blocker.command, 500) } : {})
  };
}

function decisionView(value: unknown) {
  const decision = parseJson(value);
  if (!isObject(decision)) return null;
  const scores: Record<string, number> = {};
  if (isObject(decision.scores)) {
    for (const [role, score] of Object.entries(decision.scores)) if (typeof score === 'number') scores[role] = score;
  }
  return {
    scores,
    selected: Array.isArray(decision.selected) ? decision.selected.filter((role): role is string => typeof role === 'string') : [],
    adjustments: Array.isArray(decision.adjustments) ? decision.adjustments.filter((item): item is string => typeof item === 'string').map(item => clip(item, 300)) : []
  };
}

function bindingsView(value: unknown) {
  const bindings = parseJson(value);
  if (!isObject(bindings)) return null;
  const result: Record<string, { provider: string; model: string; reasoning_effort?: string }> = {};
  for (const [role, binding] of Object.entries(bindings)) {
    if (!isObject(binding) || typeof binding.provider !== 'string' || typeof binding.model !== 'string') continue;
    result[role] = { provider: binding.provider, model: binding.model,
      ...(typeof binding.reasoning_effort === 'string' ? { reasoning_effort: binding.reasoning_effort } : {}) };
  }
  return Object.keys(result).length ? result : null;
}

function requestView(value: unknown) {
  const input = parseJson(value);
  if (!isObject(input)) return { mode: null, constraints: [] as string[], acceptance_criteria: [] as string[] };
  const list = (item: unknown) => Array.isArray(item) ? item.filter(entry => typeof entry === 'string').map(entry => clip(entry, 1000)).slice(0, 20) : [];
  return {
    mode: input.mode === 'workspace_write' || input.mode === 'read_only' ? input.mode : null,
    constraints: list(input.constraints),
    acceptance_criteria: list(input.acceptance_criteria)
  };
}

function snapshotView(value: unknown) {
  const snapshot = parseJson(value);
  if (!isObject(snapshot)) return null;
  return {
    root: clip(snapshot.root, 500),
    branch: clip(snapshot.branch, 200),
    head: clip(snapshot.head, 64),
    changed: asNumber(snapshot.changed)
  };
}

function workflowView(value: unknown) {
  const plan = parseJson(value);
  if (!isObject(plan)) return null;
  return {
    remaining: Array.isArray(plan.remaining) ? plan.remaining.filter((item): item is string => typeof item === 'string') : [],
    roles: bindingsView(JSON.stringify(plan.roles ?? {}))
  };
}

function stepsOf(db: DatabaseSync, task: string) {
  return db.prepare(`SELECT id,seq,kind,description,status,phase,assignment FROM steps
    WHERE task_id=? ORDER BY seq`).all(task) as DbRow[];
}
function callsOf(db: DatabaseSync, task: string) {
  return db.prepare('SELECT * FROM calls WHERE task_id=? ORDER BY rowid').all(task) as DbRow[];
}
function eventsOf(db: DatabaseSync, task: string) {
  return db.prepare('SELECT * FROM events WHERE task_id=? ORDER BY rowid').all(task) as DbRow[];
}

type Context = { steps: DbRow[]; calls: DbRow[]; events: DbRow[]; timeline: ReturnType<typeof buildTimeline>;
  status: TaskStatus; updated: number; request: ReturnType<typeof requestView> };

function buildContext(task: DbRow, steps: DbRow[], calls: DbRow[], events: DbRow[]): Context {
  const status = taskStatus(task, calls);
  const taskTerminal = status === 'failed' || status === 'blocked' ? status : undefined;
  const timeline = buildTimeline(steps, calls, events, taskTerminal);
  const request = requestView(task.input);
  const timestamps = [
    asNumber(task.created),
    ...calls.map(call => asNumber(call.started) + (call.elapsed_ms === null || call.elapsed_ms === undefined ? 0 : asNumber(call.elapsed_ms))),
    ...events.map(event => parseTime(event.created) ?? 0),
    asNumber(task.claimed_at)
  ].filter(time => time > 0);
  return {
    steps, calls, events, timeline,
    status,
    updated: timestamps.length ? Math.max(...timestamps) : asNumber(task.created),
    request
  };
}

function loadContext(db: DatabaseSync, task: DbRow): Context {
  const id = asText(task.id);
  return buildContext(task, stepsOf(db, id), callsOf(db, id), eventsOf(db, id));
}

function currentOf(timeline: ReturnType<typeof buildTimeline>, terminal: boolean) {
  if (terminal) return null;
  const step = timeline.find(node => node.status !== 'done') ?? null;
  if (!step) return null;
  return {
    step_id: step.step_id, label: step.label, kind: step.kind, phase: step.phase, role: step.role, status: step.status,
    provider: step.provider, model: step.model, description: step.description
  };
}

function graphOf(db: DatabaseSync, task: DbRow) {
  const id = asText(task.id);
  let relation = { root_task_id: id, parent_task_id: null as string | null, parent_step_id: null as string | null, relation: 'root', orchestration_id: id };
  let children: ReturnType<typeof taskChildren> = [];
  try { relation = taskRelation(db, id); children = taskChildren(db, id); } catch { /* Legacy fixtures may not contain task graph columns. */ }
  const ancestors: (typeof relation & { task_id: string })[] = [];
  const seen = new Set([id]);
  let parentId = relation.parent_task_id;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    try {
      const parent = taskRelation(db, parentId);
      ancestors.push({ ...parent, task_id: parentId });
      parentId = parent.parent_task_id;
    } catch { break; }
  }
  const descendants: typeof children = [];
  const pending = [...children];
  for (let i = 0; i < pending.length; i++) {
    const child = pending[i]!;
    if (seen.has(child.task_id)) continue;
    seen.add(child.task_id);
    descendants.push(child);
    if (child.children_count) {
      try { pending.push(...taskChildren(db, child.task_id)); } catch { /* Keep the verified descendants. */ }
    }
  }
  return { relation, children, ancestors, descendants };
}

function actionsOf(db: DatabaseSync, id: string) {
  try { return taskActionState(db, id); }
  catch { return { status: 'open', blocker: null, next_retry_at: null }; }
}

function summaryOf(task: DbRow, context: Context) {
  const current = currentOf(context.timeline, context.status === 'done' || context.status === 'failed');
  const lastModel = [...context.timeline].reverse().find(node => node.role !== 'router' && node.model)
    ?? [...context.timeline].reverse().find(node => node.model)
    ?? null;
  const decision = decisionView(task.decision);
  const bindings = bindingsView(task.bindings);
  const mode = context.request.mode;
  return {
    id: asText(task.id),
    short_id: asText(task.id).slice(0, 8),
    title: clip(task.title, 300),
    goal: clip(task.goal, 240),
    status: context.status,
    closed: asNumber(task.closed) === 1,
    mode,
    role: current?.role ?? null,
    phase: current?.phase ?? null,
    provider: current?.provider ?? lastModel?.provider ?? null,
    model: current?.model ?? lastModel?.model ?? null,
    step: current ? { step_id: current.step_id, label: current.label, status: current.status } : null,
    steps_done: context.timeline.filter(node => node.status === 'done').length,
    steps_total: context.timeline.length + (workflowView(task.workflow)?.remaining.length ?? 0),
    current_step: current,
    blocker: blockerView(task.blocker),
    decision: decision ? { selected: decision.selected, adjustments: decision.adjustments, scores: decision.scores } : null,
    bindings,
    created: asNumber(task.created) || null,
    updated: context.updated || null,
    worktree: snapshotView(task.snapshot)?.root ?? null,
    checkout: task.checkout ? clip(task.checkout, 500) : null
  };
}

function batchActionsFor(task: DbRow, children: DbRow[]) {
  const blocker = parseJson(task.blocker);
  const next_retry_at = task.next_retry_at == null ? null : asNumber(task.next_retry_at);
  if (task.auto_status === 'queued') {
    const unfinished = children
      .filter(c => c.status && c.status !== 'done' && !(c.status === 'failed' && asNumber(c.dismissed) === 1))
      .sort((a, b) => (a.status === 'failed' ? 0 : a.status === 'blocked' ? 1 : 2) - (b.status === 'failed' ? 0 : b.status === 'blocked' ? 1 : 2));
    const child = unfinished[0];
    if (child) {
      const problem = child.status === 'failed' || child.status === 'blocked';
      return {
        status: problem ? 'blocked' : 'waiting_on_child',
        blocker: {
          code: problem ? 'child_blocked' : 'waiting_on_child',
          message: problem ? 'A required child task is blocked or failed.' : 'Waiting for a required child task.',
          child_task_id: asText(child.id),
          child_status: asText(child.status)
        },
        next_retry_at: null
      };
    }
  }
  const status = task.auto_status === 'queued' && next_retry_at !== null ? 'retry_waiting'
    : String(task.auto_status ?? (asNumber(task.closed) === 1 ? 'done' : 'open'));
  return { status, blocker: isObject(blocker) ? blocker : null, next_retry_at };
}

function taskSummary(db: DatabaseSync, task: DbRow, context: Context, preloaded?: { actions: ReturnType<typeof actionsOf>; childrenCount: number }) {
  const base = summaryOf(task, context);
  const id = asText(task.id);
  const actions = preloaded?.actions ?? actionsOf(db, id);
  return { ...base, status: task.auto_status ? actions.status : base.status,
    blocker: task.auto_status ? (actions.blocker ? blockerView(JSON.stringify(actions.blocker)) : base.blocker) : base.blocker,
    next_retry_at: actions.next_retry_at, task_id: id, root_task_id: asText(task.root_task_id) || id,
    parent_task_id: asText(task.parent_task_id) || null, parent_step_id: asText(task.parent_step_id) || null,
    relation: asText(task.relation) || 'root', children_count: preloaded?.childrenCount ?? asNumber(task.children_count) };
}

function groupByTask(rows: DbRow[], key = 'task_id') {
  const map = new Map<string, DbRow[]>();
  for (const row of rows) {
    const id = asText(row[key]);
    const list = map.get(id);
    if (list) list.push(row); else map.set(id, [row]);
  }
  return map;
}

export function listTasks(db: DatabaseSync, options: { status?: string; q?: string; limit?: number; rootsOnly?: boolean } = {}) {
  return transaction(db, () => {
    const rows = db.prepare(`SELECT t.*, a.status AS auto_status, a.blocker, a.decision, a.bindings,
      a.checkout, a.changes, a.owner, a.claimed_at, a.input, a.next_retry_at, a.decision AS decision_raw
      FROM tasks t LEFT JOIN automation a ON a.task_id=t.id
      ORDER BY COALESCE(t.created,0) DESC, t.rowid DESC LIMIT 500`).all() as DbRow[];
    let all: ReturnType<typeof taskSummary>[] = [];
    if (rows.length) {
      const ids = rows.map(row => asText(row.id));
      const placeholders = ids.map(() => '?').join(',');
      const stepsByTask = groupByTask(db.prepare(`SELECT id,task_id,seq,kind,description,status,phase,assignment FROM steps
        WHERE task_id IN (${placeholders}) ORDER BY seq`).all(...ids) as DbRow[]);
      const callsByTask = groupByTask(db.prepare(`SELECT * FROM calls WHERE task_id IN (${placeholders}) ORDER BY rowid`).all(...ids) as DbRow[]);
      const eventsByTask = groupByTask(db.prepare(`SELECT * FROM events WHERE task_id IN (${placeholders}) ORDER BY rowid`).all(...ids) as DbRow[]);
      let childrenByTask = new Map<string, DbRow[]>();
      try {
        childrenByTask = groupByTask(db.prepare(`SELECT t.id, t.parent_task_id, a.status, a.blocker,
            EXISTS (SELECT 1 FROM events e WHERE e.task_id=t.parent_task_id AND e.category='child_dismissed' AND e.idempotency_key='dismiss:' || t.id) AS dismissed
          FROM tasks t LEFT JOIN automation a ON a.task_id=t.id
          WHERE t.parent_task_id IN (${placeholders}) ORDER BY t.rowid`).all(...ids) as DbRow[], 'parent_task_id');
      } catch { /* Legacy fixtures may not contain task graph columns. */ }
      all = rows.map(task => {
        const id = asText(task.id);
        const context = buildContext(task, stepsByTask.get(id) ?? [], callsByTask.get(id) ?? [], eventsByTask.get(id) ?? []);
        const children = childrenByTask.get(id) ?? [];
        const actions = batchActionsFor(task, children);
        return taskSummary(db, task, context, { actions, childrenCount: children.length });
      });
    }
    const visible = options.rootsOnly ? all.filter(task => !task.parent_task_id) : all;
    const counts: Record<string, number> = { all: visible.length, active: 0, queued: 0, running: 0, blocked: 0, failed: 0, done: 0, open: 0 };
    for (const task of visible) {
      counts[task.status] = (counts[task.status] ?? 0) + 1;
      if (['queued', 'running', 'open', 'retry_waiting', 'waiting_on_child'].includes(task.status)) counts.active++;
    }
    const status = options.status && (['all', 'active', 'exceptions', ...statuses].includes(options.status)) ? options.status : 'all';
    const query = (options.q ?? '').trim().toLowerCase();
    const tasks = visible
      .filter(task => status === 'all'
        || (status === 'active' ? ['queued', 'running', 'open', 'retry_waiting', 'waiting_on_child'].includes(task.status)
          : status === 'exceptions' ? ['blocked', 'failed'].includes(task.status) : task.status === status))
      .filter(task => !query || task.title.toLowerCase().includes(query) || task.goal.toLowerCase().includes(query) || task.id.toLowerCase().includes(query))
      .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
      .slice(0, Math.min(Math.max(options.limit ?? 100, 1), 500));
    return { tasks, counts, total: visible.length, generated_at: Date.now() };
  }, false);
}

export function getTask(db: DatabaseSync, id: string) {
  return transaction(db, () => {
    const task = db.prepare(`SELECT t.*, a.status AS auto_status, a.blocker, a.decision, a.bindings,
      a.checkout, a.changes, a.owner, a.claimed_at, a.input, a.repairs, a.decision AS decision_raw
      FROM tasks t LEFT JOIN automation a ON a.task_id=t.id WHERE t.id=?`).get(id) as DbRow | undefined;
    if (!task) return null;
    const context = loadContext(db, task);
    const automatic = Boolean(task.auto_status);
    const routerNode = context.timeline.find(node => node.phase === 'router') ?? null;
    const routerCall = routerNode?.calls.at(-1) ?? null;
    const routerResult = [...context.calls].reverse().find(call => asText(call.role) === 'router' && callStatus(call) === 'done')?.result;
    const decision = decisionView(task.decision) ?? decisionView(routerResult ?? null);
    const workflow = workflowView(task.workflow);
    const bindings = bindingsView(task.bindings) ?? workflow?.roles ?? null;
    const graph = graphOf(db, task);
    const actions = actionsOf(db, id);
    const summary = { ...taskSummary(db, task, context), ...graph.relation, children_count: graph.children.length };
    return {
      generated_at: Date.now(),
      relation: graph.relation,
      children: graph.children,
      graph: { ancestors: graph.ancestors, descendants: graph.descendants },
      actions,
      report: parseJson(task.result),
      task: {
        ...summary,
        goal: clip(task.goal, 4000),
        created: asNumber(task.created) || null,
        updated: context.updated || null,
        constraints: context.request.constraints,
        acceptance_criteria: context.request.acceptance_criteria,
        worktree: snapshotView(task.snapshot),
        workflow
      },
      blocker: actions.blocker ?? blockerView(task.blocker),
      worker: {
        automatic,
        availability: workerStatus(db),
        owner: task.owner === null || task.owner === undefined ? null : asNumber(task.owner),
        alive: workerAlive(task.owner),
        claimed_at: task.claimed_at === null || task.claimed_at === undefined ? null : asNumber(task.claimed_at),
        checkout: task.checkout ? clip(task.checkout, 500) : null,
        changes: task.changes ? clip(task.changes, 4000) : null,
        repairs: asNumber(task.repairs)
      },
      jev: {
        mode: automatic ? 'automatic' : 'manual',
        router: routerCall,
        decision,
        bindings
      },
      lifecycle: context.timeline,
      events: context.events.map(viewEvent),
      calls: (() => {
        const retriedIds = new Set(context.calls.map(c => c.retry_of_call_id).filter(Boolean).map(asText));
        return context.calls.map(c => viewCall(c, retriedIds));
      })(),
      stats: {
        steps: context.timeline.length,
        done: context.timeline.filter(node => node.status === 'done').length,
        calls: context.calls.length,
        retries: context.calls.filter(call => call.retry_of_call_id).length,
        unknown: context.calls.filter(call => callStatus(call) === 'unknown').length
      }
    };
  }, false);
}

function configuredRoleModels(dir: string) {
  const routerMeta = checkRouter(dir, false);
  const routerValid = !checkRouter(dir).issue;
  const routerEntry = {
    role: 'router',
    configured: routerValid,
    provider: routerMeta.config?.provider ?? 'opencode-go',
    model: routerMeta.config?.model ?? 'jev-1.14'
  };
  const roleEntries = rolesInOrder.map(role => {
    try {
      const profile = resolveProfile(dir, { role });
      const auth = providerAuth(profile.protocol, profile.auth);
      const configured = auth === 'none' || Boolean(profile.apiKey);
      return { role, configured, provider: profile.alias, model: profile.model };
    } catch {
      return { role, configured: false, provider: null as string | null, model: null as string | null };
    }
  });
  return [routerEntry, ...roleEntries];
}

export function workerOverview(db: DatabaseSync, dir: string, control?: WorkerControlState) {
  const roleModels = configuredRoleModels(dir);
  const managed: WorkerControlState = control ?? {
    managed_pid: null,
    managed_running: false,
    stopping: false,
    started_at: null,
    last_exit: null,
    logs: []
  };
  return transaction(db, () => {
    const status = workerStatus(db);
    const runningRows = db.prepare(`SELECT a.task_id, a.owner, a.claimed_at, a.input, a.bindings, t.title
      FROM automation a JOIN tasks t ON t.id=a.task_id WHERE a.status='running' ORDER BY a.claimed_at DESC`).all() as DbRow[];
    const queuedRows = db.prepare(`SELECT a.task_id, a.input, a.next_retry_at, a.blocker, t.title, t.created
      FROM automation a JOIN tasks t ON t.id=a.task_id WHERE a.status='queued' ORDER BY a.rowid LIMIT 8`).all() as DbRow[];
    const queuedCount = Number((db.prepare("SELECT count(*) AS count FROM automation WHERE status='queued'").get() as DbRow).count ?? 0);
    const runningCount = runningRows.length;

    const instances = status.instances.map(instance => {
      const activeTask = runningRows.find(row => asNumber(row.owner) === instance.pid);
      const isManaged = Boolean(managed.managed_running && managed.managed_pid === instance.pid);
      if (!activeTask) {
        return { ...instance, managed: isManaged, activity_state: 'idle' as const, current: null };
      }
      const taskId = asText(activeTask.task_id);
      const step = db.prepare("SELECT id,seq,kind,description,status,phase,assignment FROM steps WHERE task_id=? AND status!='done' ORDER BY seq LIMIT 1")
        .get(taskId) as DbRow | undefined;
      const latestCall = step
        ? db.prepare('SELECT id,role,endpoint,model,status,owner,started,elapsed_ms,progress_state,last_progress_at,attempt_no FROM calls WHERE step_id=? ORDER BY attempt_no DESC LIMIT 1')
          .get(asText(step.id)) as DbRow | undefined
        : undefined;
      const assignment = parseJson(step?.assignment);
      const bindings = bindingsView(activeTask.bindings);
      const phase = step?.phase ? asText(step.phase) : null;
      const role = phase === 'router' ? 'router'
        : (phase && roleByPhase[phase]) || (latestCall?.role ? asText(latestCall.role) : null);
      const callState = latestCall ? callStatus(latestCall) : null;
      const assigned = isObject(assignment) && typeof assignment.provider === 'string' && typeof assignment.model === 'string'
        ? { provider: assignment.provider, model: assignment.model } : null;
      const bound = role && role !== 'router' && bindings?.[role] ? bindings[role] : null;
      const callModel = latestCall ? { provider: providerOf(asText(latestCall.endpoint)), model: asText(latestCall.model) } : null;
      const configured = role ? roleModels.find(entry => entry.role === role) : null;
      const resolvedModel = callModel ?? assigned ?? bound ?? (configured?.provider && configured.model
        ? { provider: configured.provider, model: configured.model } : null);
      const input = requestView(activeTask.input);
      const progressState = latestCall?.progress_state === 'waiting' || latestCall?.progress_state === 'streaming'
        ? latestCall.progress_state : null;
      const activity_state = phase === 'router' ? 'routing' as const
        : step && asText(step.kind) === 'local' ? 'local_exec' as const
          : callState === 'running' && progressState === 'streaming' ? 'streaming' as const
            : 'calling_model' as const;
      return {
        ...instance,
        managed: isManaged,
        activity_state,
        current: {
          task_id: taskId,
          short_id: taskId.slice(0, 8),
          title: clip(activeTask.title, 200),
          mode: input.mode,
          claimed_at: activeTask.claimed_at == null ? null : asNumber(activeTask.claimed_at),
          step_id: step ? asText(step.id) : null,
          step_label: step ? `step-${String(asNumber(step.seq)).padStart(3, '0')}` : null,
          phase,
          role,
          kind: step ? asText(step.kind) : null,
          description: step ? clip(step.description, 300) : null,
          provider: resolvedModel?.provider ?? null,
          model: resolvedModel?.model ?? null,
          call_id: latestCall ? asText(latestCall.id) : null,
          call_status: callState,
          progress_state: progressState,
          call_started: latestCall ? asNumber(latestCall.started) : null,
          last_progress_at: latestCall?.last_progress_at == null ? null : asNumber(latestCall.last_progress_at),
          attempt_no: latestCall ? asNumber(latestCall.attempt_no) : null
        }
      };
    });

    const queued_tasks = queuedRows.map(row => {
      const id = asText(row.task_id);
      const input = requestView(row.input);
      return {
        task_id: id,
        short_id: id.slice(0, 8),
        title: clip(row.title, 200),
        mode: input.mode,
        created: row.created == null ? null : asNumber(row.created),
        next_retry_at: row.next_retry_at == null ? null : asNumber(row.next_retry_at),
        blocker: blockerView(row.blocker)
      };
    });

    const feed: Array<Record<string, unknown>> = [];
    const recentWorkers = db.prepare('SELECT id,pid,started_at,stopped_at,node_version FROM workers ORDER BY started_at DESC LIMIT 8').all() as DbRow[];
    for (const row of recentWorkers) {
      const pid = asNumber(row.pid);
      const wid = asText(row.id);
      feed.push({
        id: `worker-start:${wid}`,
        time: asNumber(row.started_at),
        kind: 'worker_started',
        status: 'online',
        pid,
        task_id: null,
        task_title: null,
        role: null,
        phase: null,
        provider: null,
        model: null,
        summary: `Worker 进程上线（PID ${pid} · ${asText(row.node_version)}）`,
        elapsed_ms: null,
        progress_state: null
      });
      if (row.stopped_at !== null && row.stopped_at !== undefined) {
        feed.push({
          id: `worker-stop:${wid}`,
          time: asNumber(row.stopped_at),
          kind: 'worker_stopped',
          status: 'offline',
          pid,
          task_id: null,
          task_title: null,
          role: null,
          phase: null,
          provider: null,
          model: null,
          summary: `Worker 进程停止（PID ${pid}）`,
          elapsed_ms: null,
          progress_state: null
        });
      }
    }

    const recentClaims = db.prepare(`SELECT a.task_id, a.owner, a.claimed_at, a.status, t.title
      FROM automation a JOIN tasks t ON t.id=a.task_id
      WHERE a.claimed_at IS NOT NULL ORDER BY a.claimed_at DESC LIMIT 12`).all() as DbRow[];
    for (const row of recentClaims) {
      const taskId = asText(row.task_id);
      const pid = row.owner == null ? null : asNumber(row.owner);
      const claimedAt = asNumber(row.claimed_at);
      feed.push({
        id: `claim:${taskId}:${claimedAt}`,
        time: claimedAt,
        kind: 'task_claimed',
        status: asText(row.status),
        pid,
        task_id: taskId,
        task_title: clip(row.title, 160),
        role: null,
        phase: null,
        provider: null,
        model: null,
        summary: pid ? `PID ${pid} 领取任务` : 'Worker 领取任务',
        elapsed_ms: null,
        progress_state: null
      });
    }

    const recentCalls = db.prepare(`SELECT c.id, c.task_id, c.role, c.endpoint, c.model, c.status, c.owner, c.started,
      c.elapsed_ms, c.progress_state, c.attempt_no, c.retry_of_call_id, t.title, s.phase
      FROM calls c JOIN tasks t ON t.id=c.task_id LEFT JOIN steps s ON s.id=c.step_id
      ORDER BY c.started DESC, c.rowid DESC LIMIT 18`).all() as DbRow[];
    for (const row of recentCalls) {
      const status = callStatus(row);
      const provider = providerOf(asText(row.endpoint));
      const model = asText(row.model);
      const role = asText(row.role);
      feed.push({
        id: `call:${asText(row.id)}`,
        time: asNumber(row.started),
        kind: 'model_call',
        status,
        pid: row.owner == null ? null : asNumber(row.owner),
        task_id: asText(row.task_id),
        task_title: clip(row.title, 160),
        role,
        phase: row.phase ? asText(row.phase) : null,
        provider,
        model,
        summary: `${row.retry_of_call_id ? '重试' : '调用'} ${provider} / ${model}`,
        elapsed_ms: row.elapsed_ms == null ? null : asNumber(row.elapsed_ms),
        progress_state: row.progress_state === 'waiting' || row.progress_state === 'streaming' ? row.progress_state : null
      });
    }

    const recentEvents = db.prepare(`SELECT e.id, e.task_id, e.category, e.summary, e.result, e.created, t.title, s.phase
      FROM events e JOIN tasks t ON t.id=e.task_id LEFT JOIN steps s ON s.id=e.step_id
      ORDER BY e.rowid DESC LIMIT 18`).all() as DbRow[];
    for (const row of recentEvents) {
      const created = parseTime(row.created);
      if (!created) continue;
      const parsedResult = parseJson(row.result);
      const execution = isObject(parsedResult) && isObject(parsedResult.execution) ? parsedResult.execution : null;
      const phase = row.phase ? asText(row.phase) : null;
      const role = phase && roleByPhase[phase] ? roleByPhase[phase] : null;
      feed.push({
        id: `event:${asText(row.id)}`,
        time: created,
        kind: 'step_event',
        status: execution ? (asNumber(execution.exit_code) === 0 ? 'done' : 'failed') : asText(row.category),
        pid: null,
        task_id: asText(row.task_id),
        task_title: clip(row.title, 160),
        role,
        phase,
        provider: null,
        model: null,
        summary: execution ? `${clip(row.summary, 140)}（退出码 ${asNumber(execution.exit_code)}）` : clip(row.summary, 180),
        elapsed_ms: null,
        progress_state: null
      });
    }

    feed.sort((a, b) => asNumber(b.time) - asNumber(a.time));

    return {
      ...status,
      instances,
      managed: {
        running: managed.managed_running,
        stopping: managed.stopping,
        pid: managed.managed_pid,
        started_at: managed.started_at,
        last_exit: managed.last_exit,
        logs: managed.logs
      },
      queued_count: queuedCount,
      running_count: runningCount,
      queued_tasks,
      role_models: roleModels,
      feed: feed.slice(0, 25)
    };
  }, false);
}
