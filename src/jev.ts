import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { transaction } from './database.js';
import { isSafeTransient, retryDiagnostic } from './retry.js';
import { callView, effectiveStatus } from './tasks.js';
import { Fault, fingerprint, guard } from './protection.js';
import type { Role, Submit } from './contract.js';
import { rolesInOrder } from './auto-config.js';
import { directFetch, routerTransport } from './transport.js';

const endpoint = 'https://opencode.ai/inference/go/systemone/v1/systemone';
const questions: Record<Role, string> = {
  analysis: 'Does the task need diagnosis, requirements analysis, or an implementation plan?',
  development: 'Does the task request a code or configuration change in its Git worktree?',
  testing: 'Does the task need actual local verification against its acceptance criteria?',
  documentation: 'Does the task explicitly need a documentation deliverable?',
  review: 'Does the task need an independent review of the findings or changes?'
};
const response = z.object({ model: z.string().optional(), answers: z.record(z.string(),
  z.object({ type: z.literal('noul'), noul: z.number().min(0).max(1) })),
  usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() }).optional() });

async function readRoleReply(reply: Response, eligible: string[]) {
  if (!reply.ok) {
    void reply.body?.cancel().catch(() => {});
    throw Object.assign(new Fault('router_http_error', `OpenCode Go returned HTTP ${reply.status}.`), { status: reply.status, headers: reply.headers });
  }
  const reader = reply.body?.getReader();
  if (!reader) throw new Fault('router_invalid_response', 'System One returned no response body.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65_536) {
        void reader.cancel().catch(() => {});
        throw new Fault('router_invalid_response', 'System One returned an oversized response.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const parsed = response.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (Object.keys(parsed.answers).length !== eligible.length || eligible.some(role => !Object.hasOwn(parsed.answers, role)))
    throw new Fault('router_invalid_response', 'System One returned an unexpected set of role answers.');
  return parsed;
}

/** Verify the real decision endpoint and proxy without creating a task or a routing decision. */
export async function probeJevConnection(key: string, proxyUrl?: string, send?: typeof fetch) {
  const transport = !send && proxyUrl ? routerTransport(proxyUrl) : undefined;
  const signal = AbortSignal.timeout(15000);
  try {
    await readRoleReply(await (send ?? transport?.send ?? directFetch)(endpoint, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'jev-1.14', state: 'Connection check only. No project task.',
        questions: { analysis: { type: 'noul', instructions: questions.analysis } } })
    }), ['analysis']);
  } catch (error) {
    if (error instanceof Fault && error.code === 'router_http_error') {
      const status = (error as Fault & { status: number }).status;
      const hint = status === 401 || status === 403 ? '请检查密钥与决策权限。' : status === 429 ? '请求受限或额度不足。' : '请检查决策服务。';
      throw new Fault('router_http_error', `JEV 返回 HTTP ${status}。${hint}`);
    }
    if (signal.aborted) throw new Fault('probe_timeout', 'JEV 请求在 15 秒内未完成，请检查网络和决策代理。');
    if (error instanceof TypeError) throw new Fault('probe_network', '无法连接 JEV，请检查网络和决策代理。');
    throw new Fault('router_invalid_response', 'JEV 没有返回有效的角色评分。');
  } finally { await transport?.close(); }
}

export type Decision = { scores: Partial<Record<Role, number>>; selected: Role[]; adjustments: string[] };

export async function routeTask(db: DatabaseSync, task: string, step: string, input: Submit, key: string,
  retry: string | null, send?: typeof fetch, proxyUrl?: string, safeRetry = false) {
  const eligible = rolesInOrder.filter(role => input.mode === 'workspace_write' || role !== 'development');
  const body = { model: 'jev-1.14', state: JSON.stringify({ goal: input.goal, constraints: input.constraints,
    acceptance_criteria: input.acceptance_criteria, mode: input.mode }),
  questions: Object.fromEntries(eligible.map(role => [role, { type: 'noul', instructions: questions[role] }])) };
  guard(body, 'router.outbound', [key]);
  const hash = fingerprint([task, step, endpoint, body]);
  const byId = (id: string) => db.prepare('SELECT * FROM calls WHERE id=?').get(id)!;
  const claim = transaction(db, () => {
    const previous = db.prepare('SELECT * FROM calls WHERE step_id=? ORDER BY attempt_no DESC LIMIT 1').get(step);
    if (previous && !retry) return { cached: callView(previous) };
    if (retry && (!previous || previous.id !== retry || previous.input_hash !== hash || effectiveStatus(previous) !== 'unknown' || (safeRetry && !isSafeTransient(JSON.parse(String(previous.diagnostic ?? 'null'))))))
      throw new Fault('invalid_retry', 'Retry requires the original unknown Jev call.');
    if (previous) db.prepare("UPDATE calls SET status='unknown' WHERE id=?").run(retry);
    else db.prepare("UPDATE steps SET status='claimed' WHERE id=?").run(step);
    const id = randomUUID();
    db.prepare(`INSERT INTO calls(id,task_id,step_id,input_hash,role,endpoint,model,summary,original_input,status,owner,attempt_no,retry_of_call_id,started)
      VALUES(?,?,?,?,'router','opencode-go/systemone',?,'Select workflow roles','{}','running',?,?,?,?)`)
      .run(id, task, step, hash, body.model, process.pid, previous ? Number(previous.attempt_no) + 1 : 1, retry, Date.now());
    return { id };
  });
  if (claim.cached) return claim.cached;
  const started = Date.now();
  let decision: Decision;
  let usage: string | null;
  let transport: ReturnType<typeof routerTransport> | undefined;
  try {
    if (!send && proxyUrl) transport = routerTransport(proxyUrl);
    const reply = await (send ?? transport?.send ?? directFetch)(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45_000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const parsed = await readRoleReply(reply, eligible);
    const scores = Object.fromEntries(eligible.map(role => [role, parsed.answers[role].noul])) as Decision['scores'];
    const selected = eligible.filter(role => scores[role]! >= 0.7);
    const adjustments: string[] = [];
    if (!selected.length) { selected.push('analysis'); adjustments.push('No score reached 0.7. Added analysis.'); }
    if (selected.includes('development') && !selected.includes('analysis')) {
      selected.push('analysis'); adjustments.push('Development requires analysis.');
    }
    if (selected.includes('development') && !selected.includes('testing')) {
      selected.push('testing'); adjustments.push('Development requires testing.');
    }
    decision = { scores, selected: rolesInOrder.filter(role => selected.includes(role)), adjustments };
    usage = parsed.usage ? JSON.stringify(parsed.usage) : null;
  } catch (err) {
    const diagnostic = err instanceof Fault ? { code: err.code, message: err.message }
      : { code: 'router_unusable_response', message: 'No usable System One response. Verify the endpoint, credentials and provider status.' };
    db.prepare("UPDATE calls SET status='unknown',elapsed_ms=?,diagnostic=? WHERE id=?")
      .run(Date.now() - started, JSON.stringify({ ...diagnostic, ...retryDiagnostic(err) }), claim.id);
    return callView(byId(claim.id));
  } finally {
    await transport?.close();
  }
  return transaction(db, () => {
    const result = JSON.stringify(decision);
    db.prepare("UPDATE calls SET status='done',result=?,usage=?,elapsed_ms=? WHERE id=?").run(result, usage, Date.now() - started, claim.id);
    db.prepare("UPDATE steps SET status='done' WHERE id=?").run(step);
    db.prepare('UPDATE automation SET decision=?,retry_call=NULL WHERE task_id=?').run(result, task);
    return callView(byId(claim.id));
  });
}
