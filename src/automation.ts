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
import { callView, effectiveStatus, recordProgress } from './tasks.js';
import { beginAutomaticWorkflow, advanceWorkflow } from './workflow.js';
import { isSafeTransient } from './retry.js';
import { requireEvidenceAccess } from './provider.js';
import { snapshot } from './worktree.js';
import { parentFor, taskActionState, taskChildren, taskRelation, unfinishedChild } from './task-graph.js';
import { analysisQuestion, analysisResponse, captureAnalysisEvidence, type AnalysisEvidence } from './analysis.js';
import { ownerAlive } from './worker-status.js';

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
  const graph = taskActionState(db, task);
  return { ...graph, ...taskRelation(db, task), children: taskChildren(db, task),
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

export function submitTask(db: DatabaseSync, dir: string, input: Submit, inTransaction = false) {
  guard(input, 'input', configuredSecrets(dir));
  const hash = fingerprint(input);
  const replay = () => {
    const row = db.prepare('SELECT id,input_hash FROM tasks WHERE create_key=?').get(input.idempotency_key)
      ?? db.prepare('SELECT t.id,a.input_hash FROM task_submission_aliases a JOIN tasks t ON t.id=a.task_id WHERE a.create_key=?')
        .get(input.idempotency_key);
    if (!row) return null;
    if (row.input_hash !== hash || !getState(db, String(row.id))) throw new Fault('key_conflict', 'Task key belongs to different input.');
    return String(row.id);
  };
  const submissionHash = (value: Submit) => fingerprint([
    value.title, value.goal, value.mode ?? 'read_only', value.constraints ?? [], value.acceptance_criteria ?? [],
    value.parent_task_id ?? null, value.parent_step_id ?? null,
    value.relation ?? (value.parent_task_id ? 'manual_follow_up' : 'root'),
    value.retry_policy?.mode ?? 'automatic', value.retry_policy?.max_attempts ?? 3, value.retry_policy?.base_delay_ms ?? 2000
  ]);
  const existingForInput = (tree: ReturnType<typeof snapshot>) => {
    if (input.new_run) return null;
    const identity = submissionHash(input);
    const collation = process.platform === 'win32' ? 'NOCASE' : 'BINARY';
    const rows = db.prepare(`SELECT t.id,a.input FROM tasks t JOIN automation a ON a.task_id=t.id
      WHERE json_extract(t.snapshot,'$.root')=? COLLATE ${collation}
        AND t.title=? AND t.goal=? AND a.status IN ('queued','running','blocked','failed')
      ORDER BY t.created DESC,t.rowid DESC`).all(tree.root, input.title, input.goal) as { id: string; input: string }[];
    return rows.find(row => submissionHash(JSON.parse(row.input) as Submit) === identity)?.id ?? null;
  };
  const view = (task_id: string) => ({ task_id, ...automationView(db, task_id)! });
  const existing = replay();
  if (existing) return view(existing);
  const tree = snapshot(input.worktree);
  const create = () => {
    const raced = replay();
    if (raced) return view(raced);
    const duplicate = existingForInput(tree);
    if (duplicate) {
      db.prepare('INSERT INTO task_submission_aliases(create_key,task_id,input_hash) VALUES(?,?,?)')
        .run(input.idempotency_key, duplicate, hash);
      return view(duplicate);
    }
    const parent = input.parent_task_id && input.parent_step_id ? parentFor(db, input.parent_task_id, input.parent_step_id, tree, input.mode) : null;
    const task = randomUUID();
    db.prepare('INSERT INTO tasks(id,title,goal,snapshot,create_key,input_hash,created,parent_task_id,parent_step_id,relation,root_task_id,orchestration_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(task, input.title, input.goal, JSON.stringify(tree), input.idempotency_key, hash, Date.now(), input.parent_task_id ?? null,
        input.parent_step_id ?? null, input.relation ?? (parent ? 'manual_follow_up' : 'root'), parent?.root_task_id ?? task, parent?.orchestration_id ?? task);
    db.prepare("INSERT INTO steps(id,task_id,seq,kind,description,phase) VALUES(?,?,1,'model','Select roles with Jev','router')")
      .run(randomUUID(), task);
    db.prepare("INSERT INTO automation(task_id,input,status,max_retries,retry_policy) VALUES(?,?,?, ?,?)")
      .run(task, JSON.stringify(input), 'queued', input.retry_policy?.max_attempts ?? 3, JSON.stringify(input.retry_policy ?? { mode: 'automatic' }));
    // Check at submission for actionable feedback. The worker repeats this using its own environment.
    configured(db, dir, task, ['analysis'], true);
    return view(task);
  };
  return inTransaction ? create() : transaction(db, create);
}

export function resolveTask(db: DatabaseSync, input: Resolution, inTransaction = false) {
  const { task_id: task } = input;
  const resolve = () => {
    const state = getState(db, task);
    if (!state) throw new Fault('not_found', 'Automatic task not found.');
    const blocker = state.blocker ? JSON.parse(state.blocker) as Blocker : null;
    const result = () => ({ task_id: task, ...automationView(db, task)! });
    if (input.action === 'cancel') {
      if (state.status === 'done') return result();
      if (state.status === 'running')
        throw new Fault('invalid_transition', 'A running task cannot be cancelled while a worker owns it.');
      db.prepare("UPDATE automation SET status='failed',blocker=?,owner=NULL,claimed_at=NULL,next_retry_at=NULL,retry_call=NULL WHERE task_id=?")
        .run(JSON.stringify({ code: 'cancelled', message: 'Task cancelled by user.' }), task);
      return result();
    }
    if (input.action === 'retry_call') {
      if (!input.call_id || !input.user_authorization || input.user_authorization !== `RETRY ${input.call_id}`)
        throw new Fault('authorization_required', 'Obtain explicit user authorization for this call ID: RETRY <call_id>.');
      if (state.retry_call === input.call_id || db.prepare('SELECT 1 FROM calls WHERE task_id=? AND retry_of_call_id=?').get(task, input.call_id))
        return result();
      if (state.status !== 'blocked' || blocker?.code !== 'unknown_call' || blocker.call_id !== input.call_id || !blocker.retryable)
        throw new Fault('invalid_retry', 'This call is not awaiting a retry.');
      db.prepare('UPDATE automation SET retry_call=?,next_retry_at=NULL WHERE task_id=?').run(input.call_id, task);
      db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result)
        SELECT ?,task_id,step_id,?,'user_approval',?,'[]','{}' FROM calls WHERE id=?`)
        .run(randomUUID(), fingerprint(input), input.user_authorization, input.call_id);
    } else if (input.action === 'retry_now') {
      if (input.call_id && db.prepare('SELECT 1 FROM calls WHERE task_id=? AND retry_of_call_id=?').get(task, input.call_id)) return result();
      if (input.call_id && state.retry_call === input.call_id && !blocker) return result();
      if (!input.call_id || !['queued', 'blocked'].includes(state.status) || !['transient_retry', 'transient_retry_exhausted'].includes(blocker?.code ?? '') || blocker?.call_id !== input.call_id)
        throw new Fault('invalid_retry', 'This task has no safe transient retry waiting.');
      if (blocker?.code === 'transient_retry_exhausted')
        db.prepare('UPDATE automation SET next_retry_at=NULL,retry_call=?,retry_count=0 WHERE task_id=?').run(input.call_id, task);
      else db.prepare('UPDATE automation SET next_retry_at=NULL,retry_call=? WHERE task_id=?').run(input.call_id, task);
    } else {
      const child = state.status === 'queued' ? unfinishedChild(db, task) : null;
      if (child) {
        if (child.status !== 'failed')
          throw new Fault('invalid_transition', 'Wait for the running or blocked child task before resuming the parent.');
        const openChildren = db.prepare(`SELECT t.id, a.status, a.blocker FROM tasks t JOIN automation a ON a.task_id=t.id
          WHERE t.parent_task_id=? AND a.status!='done'
            AND NOT (a.status='failed' AND EXISTS (
              SELECT 1 FROM events e WHERE e.task_id=? AND e.category='child_dismissed' AND e.idempotency_key='dismiss:' || t.id
            ))`).all(task, task) as { id: string; status: string; blocker: string | null }[];
        if (openChildren.some(item => item.status !== 'failed'))
          throw new Fault('invalid_transition', 'Resolve or cancel blocked child tasks before resuming the parent.');
        const step = db.prepare("SELECT id FROM steps WHERE task_id=? AND status!='done' ORDER BY seq LIMIT 1").get(task)
          ?? db.prepare('SELECT id FROM steps WHERE task_id=? ORDER BY seq DESC LIMIT 1').get(task);
        if (!step) throw new Fault('invalid_step', 'No step found on parent task.');
        for (const failedChild of openChildren) {
          db.prepare(`INSERT OR IGNORE INTO events(id,task_id,step_id,idempotency_key,input_hash,category,summary,evidence,result)
            VALUES(?,?,?,?,?,'child_dismissed',?,'[]',?)`).run(
            randomUUID(), task, String(step.id), `dismiss:${failedChild.id}`, fingerprint({ task, child: failedChild.id }),
            `Dismissed failed child task ${failedChild.id}.`,
            JSON.stringify({ child_task_id: failedChild.id, blocker: failedChild.blocker ? JSON.parse(failedChild.blocker) : null }));
        }
        return result();
      }
      if (state.status === 'queued' || state.status === 'running' || state.status === 'done') return result();
      if (state.status !== 'blocked' || !['configuration_required', 'runner_required', 'worktree_changed', 'evidence_denied'].includes(blocker?.code ?? ''))
        throw new Fault('invalid_transition', 'This task cannot resume without resolving its specific blocker.');
    }
    db.prepare("UPDATE automation SET status='queued',blocker=NULL WHERE task_id=?").run(task);
    return result();
  };
  return inTransaction ? resolve() : transaction(db, resolve);
}

export function scheduleTransientRetry(db: DatabaseSync, task: string, call: { call_id: unknown; attempt_no: unknown }, diagnostic: Record<string, unknown>) {
  const row = db.prepare('SELECT retry_count,max_retries,retry_policy FROM automation WHERE task_id=?').get(task) as { retry_count: number; max_retries: number; retry_policy: string | null };
  const policy = row?.retry_policy ? JSON.parse(row.retry_policy) as { mode?: string; base_delay_ms?: number } : {};
  const attempt = Number(row?.retry_count ?? 0) + 1;
  const max = Number(row?.max_retries ?? 3);
  if (policy.mode === 'manual' || attempt >= max) {
    db.prepare('UPDATE automation SET retry_call=NULL,next_retry_at=NULL WHERE task_id=?').run(task);
    setStatus(db, task, 'blocked', { code: 'transient_retry_exhausted', message: 'Automatic retries are disabled or the task used its retry budget.', call_id: String(call.call_id), retryable: true });
    return;
  }
  const delay = Math.min(600_000, Math.max(Number(diagnostic.retry_after_ms ?? 0), Number(policy.base_delay_ms ?? 2000) * 2 ** (attempt - 1)));
  transaction(db, () => {
    const blocker = { code: 'transient_retry', message: 'A transient service failure will be retried automatically.', call_id: String(call.call_id), retryable: true };
    const nextRetryAt = Date.now() + delay;
    db.prepare("UPDATE automation SET status='queued',blocker=?,retry_count=?,next_retry_at=?,retry_call=?,owner=NULL,claimed_at=NULL WHERE task_id=?")
      .run(JSON.stringify(blocker), attempt, nextRetryAt, String(call.call_id), task);
    db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result)
      SELECT ?,task_id,step_id,?,'retry_scheduled',?,'[]',? FROM calls WHERE id=? AND task_id=?`)
      .run(randomUUID(), fingerprint(blocker), blocker.message, JSON.stringify({ next_retry_at: nextRetryAt }), String(call.call_id), task);
  });
}

function recordCallFailure(db: DatabaseSync, task: string, call: { call_id: unknown; attempt_no: unknown; diagnostic?: unknown }) {
  const diagnostic = call.diagnostic && typeof call.diagnostic === 'object' ? call.diagnostic as Record<string, unknown> : {};
  if (diagnostic.safe_retry === true)
    scheduleTransientRetry(db, task, call, diagnostic);
  else unknownCall(db, task, { call_id: call.call_id, attempt_no: call.attempt_no });
}

function unknownCall(db: DatabaseSync, task: string, call: { call_id: unknown; attempt_no: unknown }) {
  db.prepare('UPDATE automation SET retry_call=NULL WHERE task_id=?').run(task);
  setStatus(db, task, 'blocked', { code: 'unknown_call', message: 'The request may have been billed. Explicit authorization is required to retry.',
    call_id: String(call.call_id), retryable: true });
}

async function processTask(db: DatabaseSync, dir: string, task: string, send?: typeof fetch, shouldStop?: () => boolean) {
  for (;;) {
    if (shouldStop?.()) {
      db.prepare("UPDATE automation SET status='queued',owner=NULL,claimed_at=NULL WHERE task_id=? AND status='running'").run(task);
      return;
    }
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
    const priorDiagnostic = prior?.diagnostic ? JSON.parse(String(prior.diagnostic)) : null;
    const safeRetry = Boolean(retry && isSafeTransient(priorDiagnostic));
    if (prior && effectiveStatus(prior) === 'unknown' && !retry) {
      recordCallFailure(db, task, { call_id: prior.id, attempt_no: prior.attempt_no, diagnostic: priorDiagnostic });
      return;
    }
    if (!state.decision) {
      const config = configured(db, dir, task, ['analysis'], true);
      if (!config) return;
      const result = await routeTask(db, task, id, input, config.key!, retry, send, config.proxyUrl, safeRetry);
      if (result.status !== 'done') { recordCallFailure(db, task, result); return; }
      db.prepare('UPDATE automation SET retry_count=0 WHERE task_id=?').run(task);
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
      const verified = db.prepare(`SELECT summary, evidence FROM events WHERE task_id=? AND category='verified' ORDER BY rowid DESC LIMIT 5`).all(task);
      const dismissed = db.prepare(`SELECT summary, result FROM events WHERE task_id=? AND category='child_dismissed' ORDER BY rowid DESC LIMIT 4`).all(task);
      const childResults = db.prepare(`SELECT title,result FROM tasks WHERE parent_task_id=?
        AND parent_step_id IN (SELECT id FROM steps WHERE task_id=?) AND result IS NOT NULL ORDER BY rowid LIMIT 4`).all(task, task);
      const verifiedFacts = verified.flatMap(v => {
        const items = [String(v.summary).slice(0, 4000)];
        const rawEvidence = JSON.parse(String(v.evidence ?? '[]')) as unknown[];
        const output = Array.isArray(rawEvidence) ? rawEvidence.filter((e): e is string => typeof e === 'string' && Boolean(e.trim())).join('\n') : '';
        if (output) items.push(`Verified output: ${output.slice(0, 4000)}`);
        return items;
      });
      const facts = [...input.acceptance_criteria.slice(0, 16).map(value => `Acceptance: ${value}`.slice(0, 16000)),
        ...childResults.map(v => `Child result from ${String(v.title).slice(0, 160)}: ${String(v.result).slice(0, 3000)}`),
        ...dismissed.map(d => `Child dismissed: ${String(d.summary).slice(0, 200)} ${String(d.result).slice(0, 1000)}`),
        ...(source.changed > 0 && input.mode === 'workspace_write'
          ? ['Note: The isolated task checkout starts from committed HEAD; uncommitted changes in the source worktree are excluded.'] : []),
        ...verifiedFacts,
        ...previous.reverse().map(v => `Prior ${v.role} opinion: ${String(v.result).slice(0, 4000)}`)].slice(0, 32);
      const structured = role === 'analysis' && (!prior || JSON.parse(String(prior.original_input)).question?.startsWith('Perform the requested analysis'));
      const maxItemText = 15_000;
      const formatEvidenceItem = (item: AnalysisEvidence) => {
        const body = item.text.length > maxItemText ? `${item.text.slice(0, maxItemText)}\n...[truncated]` : item.text;
        return `${item.ref} (${item.source.slice(0, 240)}): ${body}`;
      };
      let roleEvidence: string[] = [];
      if (!structured && (!prior || !retry)) {
        const capturedRows = db.prepare(`SELECT result FROM events WHERE task_id=? AND category='analysis_evidence' ORDER BY rowid`).all(task);
        const allCaptured = capturedRows.flatMap(row => {
          const parsed = JSON.parse(String(row.result)) as { evidence?: AnalysisEvidence[] };
          return parsed.evidence ?? [];
        });
        if (allCaptured.length) {
          try {
            requireEvidenceAccess(dir, { role, model: bindings[role]?.model, provider: bindings[role]?.provider }, root, bindings[role]);
            const reportRow = db.prepare('SELECT result FROM tasks WHERE id=?').get(task);
            const citedRefs = new Set<string>(reportRow?.result ? (JSON.parse(String(reportRow.result)).evidence_refs ?? []) : []);
            const prioritized = [
              ...allCaptured.filter(item => citedRefs.has(item.ref)),
              ...allCaptured.filter(item => !citedRefs.has(item.ref))
            ].slice(0, 16);
            roleEvidence = prioritized.map(formatEvidenceItem);
          } catch (error) {
            if (!(error instanceof Fault) || error.code !== 'evidence_denied') throw error;
          }
        }
      }
      const request: Delegate = retry && prior ? JSON.parse(String(prior.original_input)) : {
        task_id: task, step_id: id, role, goal: input.goal, constraints: input.constraints, facts, evidence: roleEvidence,
        question: phase === 'development' ? 'Return only a Git unified diff for regular files, without Markdown fences.' : String(step.description)
      };
      const history = structured ? db.prepare(`SELECT category,result FROM events WHERE step_id=?
        AND category IN ('analysis_evidence','analysis_child') ORDER BY rowid`).all(id)
        .map(row => ({ category: row.category, ...JSON.parse(String(row.result)) }) as
          { category: string; call_id: string; evidence?: AnalysisEvidence[] }) : [];
      const evidence = history.flatMap(round => round.evidence ?? []);
      const lastEvidenceCall = history.at(-1)?.call_id;
      const childAllowed = structured && !taskRelation(db, task).parent_task_id && !history.some(round => round.category === 'analysis_child');
      const ready = structured && prior?.status === 'done' && prior.id !== lastEvidenceCall;
      if (structured && !retry) {
        request.question = `${analysisQuestion}\n${childAllowed ? 'A child is permitted.' : 'A child is not permitted for this task.'}`;
        request.evidence = evidence.slice(-32).map(formatEvidenceItem);
      }
      const result = ready ? callView(prior) : await delegateModel(db, dir, {
        ...request, ...(retry && !safeRetry ? { retry_of_call_id: retry, user_authorization: `RETRY ${retry}` } : {})
      }, { safeRetry: safeRetry ? retry! : undefined, analysisRound: structured, afterCall: lastEvidenceCall });
      if (result.status !== 'done') { recordCallFailure(db, task, result); return; }
      if (structured) {
        const response = analysisResponse(String(result.result), evidence.map(item => item.ref));
        if (response.outcome === 'blocked') {
          setStatus(db, task, 'blocked', { code: 'analysis_blocked', message: response.reason });
          return;
        }
        if (response.outcome === 'need_child') {
          if (!childAllowed) throw new Fault('analysis_child_budget', 'Only one model-requested child is allowed per root task.');
          transaction(db, () => {
            db.prepare("UPDATE automation SET status='queued',owner=NULL,claimed_at=NULL,retry_call=NULL WHERE task_id=?").run(task);
            const child = submitTask(db, dir, {
              title: response.title, goal: response.goal, worktree: root, mode: 'read_only',
              constraints: input.constraints, acceptance_criteria: ['Answer the delegated analysis question with a conclusion and evidence.'],
              idempotency_key: `analysis-child:${id}`, parent_task_id: task, parent_step_id: id, relation: 'analysis_child',
              retry_policy: input.retry_policy
            }, true);
            db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result)
              VALUES(?,?,?,?,'analysis_child',?,'[]',?)`).run(randomUUID(), task, id, fingerprint(response),
                `Analysis delegated to child ${child.task_id}.`, JSON.stringify({ call_id: result.call_id, child_task_id: child.task_id }));
          });
          return;
        }
        if (response.outcome === 'need_evidence') {
          const evidenceRounds = history.filter(round => round.category === 'analysis_evidence').length;
          if (evidenceRounds >= 3) throw new Fault('analysis_evidence_budget', 'The analysis did not reach a conclusion within three evidence rounds.');
          try { requireEvidenceAccess(dir, request, root, bindings.analysis); }
          catch (err) {
            if (!(err instanceof Fault) || err.code !== 'evidence_denied') throw err;
            setStatus(db, task, 'blocked', { code: err.code, message: err.message });
            return;
          }
          const captured = captureAnalysisEvidence(state.checkout ?? root, response.requests.slice(0, 12), `E${evidenceRounds + 1}-`);
          const secrets = configuredSecrets(dir);
          for (const item of captured) {
            try { guard(item, 'analysis.evidence', secrets); }
            catch (error) {
              if (error instanceof Fault && error.code === 'sensitive_data') item.text = '[Excluded: matched configured secret policy]';
              else throw error;
            }
          }
          guard(captured, 'analysis.evidence', secrets);
          db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result)
            VALUES(?,?,?,?,'analysis_evidence',?,?,?)`).run(randomUUID(), task, id, fingerprint(response),
            `Captured analysis evidence, round ${evidenceRounds + 1}.`, JSON.stringify(captured.map(item => `${item.ref}: ${item.source}`)),
            JSON.stringify({ call_id: result.call_id, evidence: captured }));
        } else {
          transaction(db, () => {
            const report = { ...response, evidence: evidence.filter(item => response.evidence_refs.includes(item.ref)).map(({ ref, source }) => ({ ref, source })) };
            db.prepare('UPDATE tasks SET result=? WHERE id=?').run(JSON.stringify(report), task);
            db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result)
              VALUES(?,?,?,?,'analysis_result',?,?,?)`).run(randomUUID(), task, id, fingerprint(report), response.conclusion,
              JSON.stringify(report.evidence.map(item => `${item.ref}: ${item.source}`)), JSON.stringify(report));
            db.prepare("UPDATE steps SET status='done' WHERE id=?").run(id);
            advanceWorkflow(db, task);
          });
        }
      }
      db.prepare('UPDATE automation SET retry_call=NULL,retry_count=0 WHERE task_id=?').run(task);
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

export async function runOne(db: DatabaseSync, dir: string, send?: typeof fetch, shouldStop?: () => boolean) {
  const task = transaction(db, () => {
    const interrupted = db.prepare("SELECT task_id,owner,claimed_at FROM automation WHERE status='running'").all();
    for (const row of interrupted) {
      if (effectiveStatus({ status: 'running', owner: row.owner, started: row.claimed_at }) === 'unknown'
        || !ownerAlive(db, Number(row.owner), Number(row.claimed_at ?? 0)))
        db.prepare("UPDATE automation SET status='queued',owner=NULL,claimed_at=NULL WHERE task_id=?").run(row.task_id);
    }
    if (shouldStop?.()) return null;
    const next = db.prepare(`SELECT a.task_id FROM automation a WHERE a.status='queued'
      AND (a.next_retry_at IS NULL OR a.next_retry_at<=?)
      AND NOT EXISTS (SELECT 1 FROM tasks t JOIN automation c ON c.task_id=t.id
        WHERE t.parent_task_id=a.task_id AND c.status!='done'
          AND NOT (c.status='failed' AND EXISTS (
            SELECT 1 FROM events e WHERE e.task_id=a.task_id AND e.category='child_dismissed' AND e.idempotency_key='dismiss:' || t.id
          )))
      ORDER BY a.rowid LIMIT 1`).get(Date.now());
    if (!next) return null;
    db.prepare("UPDATE automation SET status='running',owner=?,claimed_at=?,next_retry_at=NULL,blocker=NULL WHERE task_id=?").run(process.pid, Date.now(), next.task_id);
    return String(next.task_id);
  });
  if (!task) return false;
  try { await processTask(db, dir, task, send, shouldStop); }
  catch (err) {
    const known = err instanceof Fault;
    setStatus(db, task, 'failed', { code: known ? err.code : 'worker_error', message: known ? err.message : 'Worker failed. Inspect the task and its checkout.' });
  }
  return true;
}
