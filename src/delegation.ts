import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Delegate } from './contract.js';
import { transaction } from './database.js';
import { maxModelContent, selectProvider } from './provider.js';
import { callView, effectiveStatus } from './tasks.js';
import { Fault, fingerprint, guard } from './protection.js';
import { advanceWorkflow } from './workflow.js';
import type { Binding } from './contract.js';
import { isSafeTransient, retryDiagnostic } from './retry.js';

function providerHint(err: unknown) {
  if (!(err instanceof Error)) return undefined;
  // Record only a local classification, since an upstream message can echo the request.
  const message = err.message;
  if (/x-opencode-session|session (?:id|header).*(?:required|missing)/i.test(message)) return 'session_header';
  if (/user.agent|unsupported client/i.test(message)) return 'client_identity';
  if (/privacy|allowed regions|global region/i.test(message)) return 'workspace_privacy';
  if (/EntitlementError|subscription required/i.test(message)) return 'subscription';
  if (/usage limit|quota exceeded/i.test(message)) return 'usage_limit';
  if (/stream(?:ing)?.*(?:required|true)|only.*streaming/i.test(message)) return 'streaming_required';
  return undefined;
}

export async function delegateModel(db: DatabaseSync, dir: string, input: Delegate, options: { safeRetry?: string; analysisRound?: boolean; afterCall?: string } = {}) {
  guard(input);
  const { task_id, step_id, retry_of_call_id: authorizedParent, user_authorization: authorization, ...fields } = input;
  const parent = authorizedParent ?? options.safeRetry;
  if ((authorizedParent && authorization !== `RETRY ${authorizedParent}`) || (!authorizedParent && authorization))
    throw new Fault('authorization_required', 'Obtain explicit user authorization for this call ID: RETRY <call_id>.');
  const step = db.prepare(`SELECT t.snapshot,s.kind,s.phase,s.assignment FROM steps s JOIN tasks t ON t.id=s.task_id
    WHERE s.id=? AND s.task_id=?`).get(step_id, task_id);
  if (step?.kind !== 'model') throw new Fault('invalid_step', 'Use a model step belonging to this task.');
  const binding: Binding | undefined = step.assignment ? JSON.parse(String(step.assignment)) : undefined;
  if (binding && (step.phase !== fields.role || (fields.model && fields.model !== binding.model) || (fields.provider && fields.provider !== binding.provider)))
    throw new Fault('assignment_conflict', 'Use the assignment pinned to this workflow step.');
  // Replays inherit the actual selection made on this step, even after defaults change.
  const previous = db.prepare('SELECT id,original_input,progress_state,status FROM calls WHERE step_id=? ORDER BY attempt_no DESC LIMIT 1').get(step_id);
  const pinned = previous ? JSON.parse(String(previous.original_input)) as Delegate : undefined;
  const original = parent ? db.prepare('SELECT progress_state FROM calls WHERE id=? AND step_id=?').get(parent, step_id)
    : options.analysisRound && previous?.id === options.afterCall && previous?.status === 'done' ? undefined : previous;
  const p = selectProvider(dir, { ...input, provider: input.provider ?? pinned?.provider, model: input.model ?? pinned?.model },
    JSON.parse(String(step.snapshot)).root, binding, original ? original.progress_state != null : undefined);
  const hash = fingerprint([task_id, step_id, fields.role, p.alias, p.baseURL, p.keyEnv, p.body, ...p.transport]);
  const byId = (id: string) => db.prepare('SELECT * FROM calls WHERE id=?').get(id);

  const claim = transaction(db, () => {
    let attempt = 1;
    if (parent) {
      const original = byId(parent);
      if (!original || original.task_id !== task_id || original.step_id !== step_id || original.input_hash !== hash || effectiveStatus(original) !== 'unknown'
          || (options.safeRetry && !isSafeTransient(JSON.parse(String(original.diagnostic ?? 'null')))))
        throw new Fault('invalid_retry', 'Retry requires the original call, same task, step, profile and outbound content.');
      const child = db.prepare('SELECT * FROM calls WHERE retry_of_call_id=?').get(parent);
      if (child) return { cached: callView(child) };
      db.prepare("UPDATE calls SET status='unknown' WHERE id=?").run(parent);
      attempt = Number(original.attempt_no) + 1;
    } else {
      const latest = db.prepare('SELECT * FROM calls WHERE step_id=? ORDER BY attempt_no DESC LIMIT 1').get(step_id);
      if (latest) {
        if (options.analysisRound && options.afterCall === latest.id && latest.status === 'done') {
          attempt = Number(latest.attempt_no) + 1;
        } else {
          if (latest.input_hash !== hash) throw new Fault('step_conflict', 'This model step already has a different request.');
          return { cached: callView(latest) };
        }
      } else {
        const claimed = db.prepare("UPDATE steps SET status='claimed' WHERE id=? AND task_id=? AND status='pending'").run(step_id, task_id);
        if (!claimed.changes) throw new Fault('step_conflict', 'Step is no longer pending.');
      }
    }
    const id = randomUUID();
    let firstProgress: number | null = null;
    let lastProgress: number | null = null;
    let lastSaved = 0;
    const client = p.client(at => {
      if (firstProgress === null) firstProgress = at;
      lastProgress = at;
      if (at - lastSaved < 1000) return;
      try {
        db.prepare("UPDATE calls SET progress_state='streaming',last_progress_at=? WHERE id=? AND status='running'").run(at, id);
        lastSaved = at;
      } catch {
        // Ignore transient SQLite write locks so progress persistence never aborts an active stream.
      }
    });
    db.prepare(`INSERT INTO calls(id,task_id,step_id,input_hash,role,endpoint,model,summary,original_input,status,owner,attempt_no,retry_of_call_id,started,progress_state)
      VALUES(?,?,?,?,?,?,?,?,?,'running',?,?,?,?,?)`).run(id, task_id, step_id, hash, fields.role, p.alias, p.model, fields.goal,
        JSON.stringify({ task_id, step_id, ...fields, ...p.selectors }), process.pid, attempt, parent ?? null, Date.now(), p.stream ? 'waiting' : null);
    if (authorizedParent) db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result)
      VALUES(?,?,?,?,'retry_authorized',?,'[]',?)`).run(randomUUID(), task_id, step_id, hash, authorization!, JSON.stringify({ parent, call_id: id }));
    return { id, client, firstProgress: () => firstProgress, lastProgress: () => lastProgress };
  });
  if (claim.cached) return claim.cached;
  const started = Date.now();
  let result: string;
  let usage: Record<string, number> | null = null;
  try {
    const reply = await claim.client();
    const content = reply.content;
    if (typeof content !== 'string' || !content.trim() || content.length > maxModelContent)
      throw new Fault('unusable_response', 'Model response empty or too large.');
    guard(content, 'response.content', p.secrets);
    result = content;
    const tokenUsage: Record<string, number> = {};
    if (reply.usage) {
      const { prompt_tokens, completion_tokens, total_tokens } = reply.usage;
      if ([prompt_tokens, completion_tokens, total_tokens].every(n => Number.isSafeInteger(n) && n >= 0))
        Object.assign(tokenUsage, { prompt_tokens, completion_tokens, total_tokens });
    }
    const fp = claim.firstProgress();
    if (p.stream && fp !== null) tokenUsage.first_token_ms = Math.max(0, fp - started);
    if (Object.keys(tokenUsage).length) usage = tokenUsage;
  } catch (err) {
    // Provider errors can contain a complete request or response. Persist only safe diagnostics.
    const status = err && typeof err === 'object' && 'status' in err ? err.status : undefined;
    const diagnostic = err instanceof Fault ? { code: err.code, field: err.field, rule: err.rule, message: err.message }
      : { code: 'upstream_error', ...(typeof status === 'number' && Number.isInteger(status) ? { http_status: status } : {}),
        hint: providerHint(err), message: 'No usable response. Verify endpoint, credentials and provider status.' };
    const safe = retryDiagnostic(err);
    const fp = claim.firstProgress();
    const partialUsage = p.stream && fp !== null ? JSON.stringify({ first_token_ms: Math.max(0, fp - started) }) : null;
    db.prepare("UPDATE calls SET status='unknown',elapsed_ms=?,usage=COALESCE(?,usage),diagnostic=?,last_progress_at=? WHERE id=? AND status='running'")
      .run(Date.now() - started, partialUsage, JSON.stringify({ ...diagnostic, ...safe }), claim.lastProgress(), claim.id);
    return callView(byId(claim.id)!);
  }
  return transaction(db, () => {
    const fp = claim.firstProgress();
    db.prepare("UPDATE calls SET status='done',result=?,usage=?,elapsed_ms=?,progress_state=CASE WHEN ? THEN 'streaming' ELSE progress_state END,last_progress_at=? WHERE id=?")
      .run(result, usage ? JSON.stringify(usage) : null, Date.now() - started, p.stream && fp !== null ? 1 : 0, claim.lastProgress(), claim.id);
    if (!options.analysisRound) {
      db.prepare("UPDATE steps SET status='done' WHERE id=?").run(step_id);
      if (binding) advanceWorkflow(db, task_id);
    }
    return callView(byId(claim.id)!);
  });
}
