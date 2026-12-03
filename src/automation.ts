import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { checkRole, checkRouter, checkRunner, configureCommand, type ConfigIssue } from './auto-config.js';
import type { Binding, Delegate, Resolution, Role, Submit } from './contract.js';
import { transaction } from './database.js';
import { delegateModel } from './delegation.js';
import { routeTask, type Decision } from './jev.js';
import { applyPatch, changeSummary, createCheckout, localCheck, writeDraft } from './runner.js';
import { Fault, fingerprint, guard } from './protection.js';
import { configuredSecrets } from './catalog.js';
import { effectiveStatus, recordProgress } from './tasks.js';
import { beginAutomaticWorkflow } from './workflow.js';
import { snapshot } from './worktree.js';

type Blocker = { code: string; message: string; call_id?: string; retryable?: boolean; issues?: ConfigIssue[]; command?: string };
type State = { task_id: string; status: string; blocker: string | null; input: string; snapshot: string;
  decision: string | null; bindings: string | null; checkout: string | null; changes: string | null; retry_call: string | null; closed: number };

function getState(db: DatabaseSync, task: string) {
  return db.prepare('SELECT a.*,t.snapshot,t.closed FROM automation a JOIN tasks t ON t.id=a.task_id WHERE a.task_id=?').get(task) as State | undefined;
}

export function automationView(db: DatabaseSync, task: string) {
  const row = getState(db, task);
  if (!row) return null;
  const count = db.prepare('SELECT role, count(*) AS attempts FROM calls WHERE task_id=? GROUP BY role').all(task);
  return { status: row.status, blocker: row.blocker ? JSON.parse(row.blocker) as Blocker : null,
    decision: row.decision ? JSON.parse(row.decision) as Decision : null, checkout: row.checkout, changes: row.changes,
    call_counts: Object.fromEntries(['router', 'analysis', 'development', 'testing', 'documentation', 'review'].map(role =>
      [role, count.find(entry => entry.role === role)?.attempts ?? 0])) };
}

function setStatus(db: DatabaseSync, task: string, status: 'blocked' | 'done' | 'failed', blocker?: Blocker) {
  db.prepare('UPDATE automation SET status=?,blocker=?,owner=NULL,claimed_at=NULL WHERE task_id=?')
    .run(status, blocker ? JSON.stringify(blocker) : null, task);
}

function configured(db: DatabaseSync, dir: string, task: string, names: Role[], route: boolean,
  pinned?: Partial<Record<Role, Binding>>) {
  const issues: ConfigIssue[] = [];
  const router = route ? checkRouter(dir) : undefined;
  if (router?.issue) issues.push(router.issue);
  const bindings: Partial<Record<Role, Binding>> = {};
  for (const name of names) {
    const result = checkRole(dir, name, pinned?.[name]);
    if ('issue' in result) issues.push(result.issue);
    else bindings[name] = result.binding;
  }
  if (issues.length) {
    setStatus(db, task, 'blocked', { code: 'configuration_required', message: 'Configure the required models, then resume this task.',
      issues, command: configureCommand });
    return null;
  }
  return { bindings, key: router?.key, proxyUrl: router?.config?.proxy_url };
}

export function submitTask(db: DatabaseSync, dir: string, input: Submit) {
  guard(input, 'input', configuredSecrets(dir));
  const hash = fingerprint(input);
  const replay = () => {
    const row = db.prepare('SELECT id,input_hash FROM tasks WHERE create_key=?').get(input.idempotency_key);
    if (!row) return null;
    if (row.input_hash !== hash || !getState(db, String(row.id))) throw new Fault('key_conflict', 'Task key belongs to different input.');
    return String(row.id);
  };
  const view = (task_id: string) => ({ task_id, ...automationView(db, task_id)! });
  const existing = replay();
  if (existing) return view(existing);
  const tree = snapshot(input.worktree);
  return transaction(db, () => {
    const raced = replay();
    if (raced) return view(raced);
    const task = randomUUID();
    db.prepare('INSERT INTO tasks(id,title,goal,snapshot,create_key,input_hash,created) VALUES(?,?,?,?,?,?,?)')
      .run(task, input.title, input.goal, JSON.stringify(tree), input.idempotency_key, hash, Date.now());
    db.prepare("INSERT INTO steps(id,task_id,seq,kind,description,phase) VALUES(?,?,1,'model','Select roles with Jev','router')")
      .run(randomUUID(), task);
    db.prepare("INSERT INTO automation(task_id,input,status) VALUES(?,?,'queued')").run(task, JSON.stringify(input));
    // Check at submission for actionable feedback. The worker repeats this using its own environment.
    configured(db, dir, task, ['analysis'], true);
    return view(task);
  });
}

export function resolveTask(db: DatabaseSync, input: Resolution, inTransaction = false) {
  const { task_id: task } = input;
  const resolve = () => {
    const state = getState(db, task);
    if (!state) throw new Fault('not_found', 'Automatic task not found.');
    const blocker = state.blocker ? JSON.parse(state.blocker) as Blocker : null;
    const result = () => ({ task_id: task, ...automationView(db, task)! });
    if (input.action === 'retry_call') {
      if (!input.call_id || !input.user_authorization || input.user_authorization !== `RETRY ${input.call_id}`)
        throw new Fault('authorization_required', 'Obtain explicit user authorization for this call ID: RETRY <call_id>.');
      if (state.retry_call === input.call_id || db.prepare('SELECT 1 FROM calls WHERE task_id=? AND retry_of_call_id=?').get(task, input.call_id))
        return result();
      if (state.status !== 'blocked' || blocker?.code !== 'unknown_call' || blocker.call_id !== input.call_id || !blocker.retryable)
        throw new Fault('invalid_retry', 'This call is not awaiting a retry.');
      db.prepare('UPDATE automation SET retry_call=? WHERE task_id=?').run(input.call_id, task);
      db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result)
        SELECT ?,task_id,step_id,?,'user_approval',?,'[]','{}' FROM calls WHERE id=?`)
        .run(randomUUID(), fingerprint(input), input.user_authorization, input.call_id);
    } else {
      if (state.status === 'queued' || state.status === 'running' || state.status === 'done') return result();
      if (state.status !== 'blocked' || !['configuration_required', 'runner_required', 'worktree_changed'].includes(blocker?.code ?? ''))
        throw new Fault('invalid_transition', 'This task cannot resume without resolving its specific blocker.');
    }
    db.prepare("UPDATE automation SET status='queued',blocker=NULL WHERE task_id=?").run(task);
    return result();
  };
  return inTransaction ? resolve() : transaction(db, resolve);
}

function unknownCall(db: DatabaseSync, task: string, call: { call_id: unknown; attempt_no: unknown }) {
  db.prepare('UPDATE automation SET retry_call=NULL WHERE task_id=?').run(task);
  setStatus(db, task, 'blocked', { code: 'unknown_call', message: 'The request may have been billed. Explicit authorization is required to retry.',
    call_id: String(call.call_id), retryable: call.attempt_no === 1 });
}

async function processTask(db: DatabaseSync, dir: string, task: string, send?: typeof fetch) {
  for (;;) {
    const state = getState(db, task)!;
    if (state.status !== 'running') return;
    if (state.closed) {
      if (state.checkout) {
        let changes = changeSummary(state.checkout);
        try { guard(changes, 'checkout.changes', configuredSecrets(dir)); } catch { changes = '[REDACTED]'; }
        db.prepare('UPDATE automation SET changes=? WHERE task_id=?').run(changes, task);
      }
      setStatus(db, task, 'done');
      return;
    }
    const input: Submit = JSON.parse(state.input);
    const source: ReturnType<typeof snapshot> = JSON.parse(state.snapshot);
    const root = source.root;
    if (!state.checkout) {
      // Config can change while paused, so compare the source revision instead of the status digest.
      const current = snapshot(root);
      if (current.head !== source.head || current.branch !== source.branch) {
        setStatus(db, task, 'blocked', { code: 'worktree_changed', message: 'Restore the original branch and commit, or submit a new task.' });
        return;
      }
    }
    const step = db.prepare("SELECT * FROM steps WHERE task_id=? AND status!='done' ORDER BY seq LIMIT 1").get(task);
    const id = String(step?.id ?? '');
    const phase = String(step?.phase ?? '');
    const prior = step?.kind === 'model' ? db.prepare('SELECT * FROM calls WHERE step_id=? ORDER BY attempt_no DESC LIMIT 1').get(id) : undefined;
    const retry = prior && prior.id === state.retry_call ? state.retry_call : null;
    if (prior && effectiveStatus(prior) === 'unknown' && !retry) {
      unknownCall(db, task, { call_id: String(prior.id), attempt_no: prior.attempt_no });
      return;
    }
    if (!state.decision) {
      const config = configured(db, dir, task, ['analysis'], true);
      if (!config) return;
      const result = await routeTask(db, task, id, input, config.key!, retry, send, config.proxyUrl);
      if (result.status !== 'done') { unknownCall(db, task, result); return; }
      continue;
    }
    const decision: Decision = JSON.parse(state.decision);
    if (!state.bindings) {
      const names = [...new Set<Role>(['analysis', ...decision.selected])];
      const config = configured(db, dir, task, names, false);
      if (!config) return;
      transaction(db, () => {
        db.prepare('UPDATE automation SET bindings=? WHERE task_id=?').run(JSON.stringify(config.bindings), task);
        beginAutomaticWorkflow(db, task, decision.selected, config.bindings, input.mode === 'workspace_write');
      });
      continue;
    }
    if (!step) throw new Fault('invalid_step', 'No runnable step was found.');
    if (step.kind === 'model') {
      const role = phase as Role;
      const bindings: Partial<Record<Role, Binding>> = JSON.parse(state.bindings);
      if (!configured(db, dir, task, [role], false, bindings)) return;
      const previous = db.prepare(`SELECT role,result FROM calls WHERE task_id=? AND role!='router' AND status='done' ORDER BY rowid DESC LIMIT 5`).all(task);
      const verified = db.prepare(`SELECT summary FROM events WHERE task_id=? AND category='verified' ORDER BY rowid DESC LIMIT 5`).all(task);
      const facts = [...input.acceptance_criteria.slice(0, 16).map(value => `Acceptance: ${value}`.slice(0, 16000)),
        ...verified.map(v => String(v.summary).slice(0, 4000)), ...previous.reverse().map(v => `Prior ${v.role} opinion: ${String(v.result).slice(0, 4000)}`)];
      const request: Delegate = retry && prior ? JSON.parse(String(prior.original_input)) : {
        task_id: task, step_id: id, role, goal: input.goal, constraints: input.constraints, facts, evidence: [],
        question: phase === 'development' ? 'Return only a Git unified diff for regular files, without Markdown fences.' : String(step.description)
      };
      const result = await delegateModel(db, dir, { ...request, ...(retry ? { retry_of_call_id: retry, user_authorization: `RETRY ${retry}` } : {}) });
      if (result.status !== 'done') { unknownCall(db, task, result); return; }
      db.prepare('UPDATE automation SET retry_call=NULL WHERE task_id=?').run(task);
      continue;
    }
    if (step.status === 'claimed') {
      setStatus(db, task, 'failed', { code: 'local_execution_interrupted', message: 'The worker stopped during a local step. Inspect its checkout and submit a new task.' });
      return;
    }
    const runner = phase === 'run_tests' ? checkRunner(dir, root, decision.selected.includes('development') ? 'test' : 'check') : undefined;
    if (runner?.issue) {
      setStatus(db, task, 'blocked', { code: 'runner_required', message: 'Configure the trusted local verification command, then resume.', issues: [runner.issue] });
      return;
    }
    let checkout = state.checkout;
    if (!checkout && input.mode === 'workspace_write' && (decision.selected.includes('development') || phase === 'write_docs')) {
      checkout = createCheckout(dir, source, task);
      db.prepare('UPDATE automation SET checkout=? WHERE task_id=?').run(checkout, task);
    }
    const here = checkout ?? root;
    db.prepare("UPDATE steps SET status='claimed' WHERE id=? AND status='pending'").run(id);
    let summary: string;
    let execution: Awaited<ReturnType<typeof localCheck>> | undefined;
    if (runner?.command) {
      execution = await localCheck(here, runner.command, configuredSecrets(dir));
      summary = execution.summary;
    } else {
      const role = phase === 'apply_patch' ? 'development' : 'documentation';
      const draft = db.prepare("SELECT result FROM calls WHERE task_id=? AND role=? AND status='done' ORDER BY rowid DESC LIMIT 1").get(task, role);
      if (!checkout || !draft) throw new Fault('missing_artifact', 'No approved task checkout or model output exists for this step.');
      summary = phase === 'apply_patch' ? applyPatch(checkout, String(draft.result)) : writeDraft(checkout, String(draft.result));
    }
    const evidence = execution ? [execution.output].filter(Boolean) : [];
    transaction(db, () => {
      db.prepare("UPDATE steps SET status='pending' WHERE id=? AND status='claimed'").run(id);
      recordProgress(db, { task_id: task, step_id: id, action: 'complete_local', category: 'verified',
        idempotency_key: id, summary, evidence, execution: execution && { command: execution.command, exit_code: execution.exit_code, summary } }, true);
    });
  }
}

export async function runOne(db: DatabaseSync, dir: string, send?: typeof fetch) {
  const task = transaction(db, () => {
    const interrupted = db.prepare("SELECT task_id,owner,claimed_at FROM automation WHERE status='running'").all();
    for (const row of interrupted) {
      if (effectiveStatus({ status: 'running', owner: row.owner, started: row.claimed_at }) === 'unknown')
        db.prepare("UPDATE automation SET status='queued',owner=NULL,claimed_at=NULL WHERE task_id=?").run(row.task_id);
    }
    const next = db.prepare("SELECT task_id FROM automation WHERE status='queued' ORDER BY rowid LIMIT 1").get();
    if (!next) return null;
    db.prepare("UPDATE automation SET status='running',owner=?,claimed_at=? WHERE task_id=?").run(process.pid, Date.now(), next.task_id);
    return String(next.task_id);
  });
  if (!task) return false;
  try { await processTask(db, dir, task, send); }
  catch (err) {
    const known = err instanceof Fault;
    setStatus(db, task, 'failed', { code: known ? err.code : 'worker_error', message: known ? err.message : 'Worker failed. Inspect the task and its checkout.' });
  }
  return true;
}
