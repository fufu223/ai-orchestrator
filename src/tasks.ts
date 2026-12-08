import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Create, Progress } from './contract.js';
import { transaction } from './database.js';
import { Fault, fingerprint, guard } from './protection.js';
import { snapshot } from './worktree.js';
import { advanceWorkflow } from './workflow.js';
import { taskRelation, taskChildren } from './task-graph.js';

function addStep(db: DatabaseSync, task: string, step: Create['first_step']) {
  const id = randomUUID();
  db.prepare(`INSERT INTO steps(id,task_id,seq,kind,description)
    SELECT ?,?,coalesce(max(seq),0)+1,?,? FROM steps WHERE task_id=?`)
    .run(id, task, step.kind, step.description, task);
  return id;
}

export function createTask(db: DatabaseSync, input: Create) {
  guard(input);
  const hash = fingerprint(input);
  function existing() {
    if (!input.idempotency_key) return;
    if (db.prepare('SELECT 1 FROM task_submission_aliases WHERE create_key=?').get(input.idempotency_key))
      throw new Fault('key_conflict', '该提交键已用于自动任务。');
    const row = db.prepare(`SELECT t.id task_id,s.id step_id,t.input_hash FROM tasks t
      JOIN steps s ON t.id=s.task_id AND s.seq=1 WHERE t.create_key=?`).get(input.idempotency_key);
    if (!row) return;
    if (row.input_hash !== hash) throw new Fault('key_conflict', 'Create key already used for different input.');
    return { task_id: row.task_id, step_id: row.step_id };
  }
  const cached = existing();
  if (cached) return cached;
  const tree = snapshot(input.worktree);
  return transaction(db, () => {
    const raced = existing();
    if (raced) return raced;
    const task_id = randomUUID();
    db.prepare('INSERT INTO tasks(id,title,goal,snapshot,create_key,input_hash,created) VALUES(?,?,?,?,?,?,?)')
      .run(task_id, input.title, input.goal, JSON.stringify(tree), input.idempotency_key ?? null, hash, Date.now());
    return { task_id, step_id: addStep(db, task_id, input.first_step) };
  });
}

export function recordProgress(db: DatabaseSync, input: Progress, inTransaction = false) {
  guard(input);
  const { task_id, step_id, action, idempotency_key, next_step } = input;
  const hash = fingerprint(input);
  const record = () => {
    const saved = db.prepare('SELECT input_hash,result FROM events WHERE task_id=? AND idempotency_key=?').get(task_id, idempotency_key);
    if (saved) {
      if (saved.input_hash !== hash) throw new Fault('key_conflict', 'Progress key already used for different input.');
      return JSON.parse(String(saved.result));
    }
    const step = db.prepare('SELECT s.*,t.closed FROM steps s JOIN tasks t ON t.id=s.task_id WHERE s.task_id=? AND s.id=?').get(task_id, step_id);
    if (!step || step.closed) throw new Fault('invalid_step', 'Use a step belonging to an open task.');
    if (step.phase && (next_step || action === 'follow_up' || action === 'close_task'))
      throw new Fault('workflow_managed', 'Next steps are managed by the workflow.');
    const testGate = step.phase === 'run_tests' && action === 'complete_local';
    if (Boolean(input.execution) !== testGate)
      throw new Fault('execution_required', 'Supply command, exit_code and summary when completing the local test step.');
    if (action === 'complete_local') {
      if (step.kind !== 'local' || step.status !== 'pending') throw new Fault('invalid_transition', 'Only a pending local step can be completed here.');
      db.prepare("UPDATE steps SET status='done' WHERE id=?").run(step_id);
    } else if (action === 'follow_up') {
      if (step.status !== 'done' || !next_step) throw new Fault('invalid_transition', 'Follow-up requires a completed step and a next step.');
    } else if (next_step) throw new Fault('invalid_transition', 'Use complete_local or follow_up to create a step.');
    if (action === 'close_task') {
      if (db.prepare("SELECT 1 FROM steps WHERE task_id=? AND status!='done' LIMIT 1").get(task_id))
        throw new Fault('open_steps', 'Complete outstanding steps before closing the task.');
      db.prepare('UPDATE tasks SET closed=1 WHERE id=?').run(task_id);
    }
    const nextId = step.phase && action === 'complete_local' ? advanceWorkflow(db,task_id,!!input.execution?.exit_code) : next_step ? addStep(db, task_id, next_step) : null;
    const result = { event_id: randomUUID(), task_id, step_id, next_step_id: nextId, ...(input.execution ? { execution: input.execution } : {}) };
    db.prepare('INSERT INTO events(id,task_id,step_id,idempotency_key,input_hash,category,summary,evidence,result) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(result.event_id, task_id, step_id, idempotency_key, hash, input.category, input.summary, JSON.stringify(input.evidence), JSON.stringify(result));
    return result;
  };
  return inTransaction ? record() : transaction(db, record);
}

type Row = NonNullable<ReturnType<ReturnType<DatabaseSync['prepare']>['get']>>;
const processStarted = Date.now() - process.uptime() * 1000;
export function effectiveStatus(call: Row) {
  if (call.status !== 'running') return String(call.status);
  if (call.owner === process.pid && Number(call.started) < processStarted - 1000) return 'unknown';
  try { process.kill(Number(call.owner), 0); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') return 'unknown'; }
  return 'running';
}

export function callView(row: Row) {
  const status = effectiveStatus(row);
  return { call_id: row.id, task_id: row.task_id, step_id: row.step_id, status, attempt_no: row.attempt_no,
    retry_of_call_id: row.retry_of_call_id, role: row.role, endpoint: row.endpoint, model: row.model,
    goal: row.summary, result: row.result, elapsed_ms: row.elapsed_ms, usage: JSON.parse(String(row.usage ?? 'null')),
    progress_state: row.progress_state ?? null, last_progress_at: row.last_progress_at ?? null,
    diagnostic: row.diagnostic ? JSON.parse(String(row.diagnostic)) : null,
    retry_input: status === 'unknown' ? JSON.parse(String(row.original_input)) : null,
    notice: status === 'unknown' ? 'Upstream may have billed this call. Ask the user before retrying this call ID.' : null };
}

export function resumeTask(db: DatabaseSync, task: string) {
  const records = transaction(db, () => {
    const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(task);
    if (!row) throw new Fault('not_found', 'Task not found.');
    const steps = db.prepare('SELECT id,seq,kind,description,status,phase,assignment FROM steps WHERE task_id=? ORDER BY seq').all(task)
      .map(s => ({ ...s, assignment: JSON.parse(String(s.assignment ?? 'null')), status: s.status, label: `step-${String(s.seq).padStart(3, '0')}` }));
    const events = db.prepare('SELECT id,step_id,category,summary,evidence,created,result FROM events WHERE task_id=? ORDER BY rowid').all(task)
      .map(({ result, ...e }) => ({ ...e, category: e.category, evidence: JSON.parse(String(e.evidence)), execution: JSON.parse(String(result)).execution ?? null }));
    const calls = db.prepare('SELECT * FROM calls WHERE task_id=? ORDER BY rowid').all(task).map(callView);
    return { task_id: task, title: row.title, goal: row.goal, closed: Boolean(row.closed), original: JSON.parse(String(row.snapshot)),
      ...taskRelation(db, task), children: taskChildren(db, task), report: JSON.parse(String(row.result ?? 'null')),
       workflow: JSON.parse(String(row.workflow ?? 'null')), steps, events, verified_facts: events.filter(e => e.category === 'verified'), model_opinions: calls.filter(c => c.status === 'done'),
      unknown_calls: calls.filter(c => c.status === 'unknown'), calls, todo: steps.filter(s => s.status !== 'done') };
  }, false);
  let current = null;
  try { current = snapshot(records.original.root); } catch (err) { if (!(err instanceof Fault)) throw err; }
  return { ...records, current, worktree_state: current === null ? 'unavailable' : fingerprint(current) === fingerprint(records.original) ? 'unchanged' : 'changed' };
}
