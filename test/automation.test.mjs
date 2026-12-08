import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openStore } from '../dist/database.js';
import { resolveTask, runOne, submitTask } from '../dist/automation.js';
import { resumeTask } from '../dist/tasks.js';
import { submit } from '../dist/contract.js';

const bin = file => fileURLToPath(new URL(`../dist/${file}.js`, import.meta.url));
const router = { provider: 'opencode-go', model: 'jev-1.14', key_env: 'FIXTURE_JEV_KEY' };
const endpoint = 'https://opencode.ai/inference/go/systemone/v1/systemone';
const names = ['analysis', 'development', 'testing', 'documentation', 'review'];
const auth = 'sample-je-v-credential';
const roleAuth = 'sample-role-credential';
const analysisReport = conclusion => JSON.stringify({ outcome: 'analysis_complete', conclusion, evidence_refs: [], hypotheses: [], open_questions: [] });

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'orchestrator-auto-'));
  const tree = join(root, 'repo'), home = join(root, 'home');
  mkdirSync(tree); mkdirSync(home);
  const git = (...args) => execFileSync('git', ['-C', tree, ...args], { stdio: 'pipe' });
  git('init', '-b', 'main');
  writeFileSync(join(tree, '.gitattributes'), 'menu.txt text eol=lf\n');
  writeFileSync(join(tree, 'menu.txt'), 'configured menu host unavailable\n');
  git('add', '.gitattributes', 'menu.txt');
  git('-c', 'user.name=Example', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');
  const chat = [], chatAuth = [], clients = [], responses = [], requested = [];
  let scores = {};
  const decisionResponse = body => ({ answers: Object.fromEntries(Object.keys(body.questions).map(name =>
    [name, { type: 'noul', noul: scores[name] ?? 0.1 }])), usage: { input_tokens: 12, output_tokens: 3 } });
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    if (req.url === '/fixture-menu') { res.writeHead(200); return res.end('fixture frontend'); }
    if (req.url === '/fixture-systemone') {
      const input = JSON.parse(body);
      requested.push(input);
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(decisionResponse(input)));
    }
    chat.push(JSON.parse(body));
    chatAuth.push(req.headers.authorization);
    const response = responses.length ? responses.shift() : chat.at(-1).model === 'analysis' ? JSON.stringify({ outcome: 'analysis_complete', conclusion: 'The configured menu endpoint is unreachable.', evidence_refs: [], hypotheses: [], open_questions: [] }) : 'The configured menu endpoint is unreachable.';
    if (response === null) return res.destroy();
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: response } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const db = openStore(home);
  const configFile = join(home, 'config.json'), roleFile = join(tree, '.ai-orchestrator.roles.json');
  let settings = {};
  const saveSettings = () => writeFileSync(configFile, JSON.stringify(settings));
  const configure = (value = router) => { settings.router = value; saveSettings(); };
  const bind = list => {
    settings.roles = Object.fromEntries(list.map(model => [model, {
      base_url: `http://127.0.0.1:${server.address().port}/v1`, api_key: roleAuth, model
    }]));
    saveSettings();
  };
  const env = { AI_ORCHESTRATOR_HOME: home, FIXTURE_JEV_KEY: auth };
  const previousRouterKey = process.env.FIXTURE_JEV_KEY;
  process.env.FIXTURE_JEV_KEY = auth;
  t.after(() => {
    if (previousRouterKey === undefined) delete process.env.FIXTURE_JEV_KEY;
    else process.env.FIXTURE_JEV_KEY = previousRouterKey;
  });
  t.after(async () => {
    await Promise.allSettled(clients.map(client => client.close()));
    db.close(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.equal(join(tmpdir(), root.split(/[\\/]/).at(-1)), root);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  async function connect() {
    const client = new Client({ name: 'auto-fixture', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin('server')], env }));
    clients.push(client);
    return async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, undefined, JSON.stringify(result.content));
      return JSON.parse(result.content[0].text);
    };
  }
  const input = submit.parse({ title: 'Embedded menu', goal: 'Diagnose the embedded Phase II menu connection failure.', worktree: tree,
    acceptance_criteria: ['Record the configured route and verify connectivity locally.'], idempotency_key: 'embedded-menu' });
  const send = (selected = {}) => async (url, init) => {
    assert.equal(url, endpoint);
    assert.equal(init.headers.Authorization, `Bearer ${auth}`);
    const body = JSON.parse(init.body); requested.push(body);
    assert.equal(body.model, 'jev-1.14');
    assert.ok(!body.state.includes(tree));
    scores = selected;
    return Response.json(decisionResponse(body));
  };
  const run = (scores, connection = db) => runOne(connection, home, send(scores));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function worker() {
    const preload = join(home, 'worker-fixture.mjs');
    writeFileSync(preload, `const fetchOriginal = globalThis.fetch;
      globalThis.fetch = (url, init) => fetchOriginal(String(url) === ${JSON.stringify(endpoint)} ? ${JSON.stringify(`${base}/fixture-systemone`)} : url, init);`);
    const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, bin('worker'), '--once'],
      { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error(`worker exit ${code}: ${stderr}`)));
    });
  }
  return { tree, home, db, input, configure, bind, connect, chat, chatAuth, requested, run, configFile, roleFile, env, responses, base, worker };
}

test('same unfinished request reuses its failed task across submission keys', async t => {
  const f = await fixture(t);
  const first = submitTask(f.db, f.home, f.input);
  assert.equal(first.status, 'blocked');
  f.db.prepare("UPDATE automation SET status='failed' WHERE task_id=?").run(first.task_id);
  const duplicate = submitTask(f.db, f.home, { ...f.input, idempotency_key: 'embedded-menu-retry' });
  assert.equal(duplicate.task_id, first.task_id);
  assert.equal(duplicate.status, 'failed');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tasks').get().n, 1);
  assert.equal(await f.run(), false);
  const fresh = submitTask(f.db, f.home, { ...f.input, idempotency_key: 'embedded-menu-new-run', new_run: true });
  assert.notEqual(fresh.task_id, first.task_id);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tasks').get().n, 2);
  assert.equal(submitTask(f.db, f.home, { ...f.input, idempotency_key: 'embedded-menu-retry' }).task_id, first.task_id);
  assert.throws(() => submitTask(f.db, f.home, { ...f.input, title: 'Another request', idempotency_key: 'embedded-menu-retry' }), { code: 'key_conflict' });
});

test('one MCP submission blocks before dispatch, resumes with the same Jev decision, and records local evidence', async t => {
  const f = await fixture(t);
  const call = await f.connect();
  const task = await call('submit_task', f.input);
  assert.equal(task.status, 'blocked');
  assert.equal(task.blocker.code, 'configuration_required');
  assert.deepEqual(task.blocker.issues.map(issue => issue.path), [f.configFile, f.configFile]);
  // An old project binding cannot override the local settings or trigger manager discovery.
  writeFileSync(f.roleFile, '{"roles":{"analysis":{"source":"cockpit","provider":"retired","model":"retired"}}}');
  assert.equal(await f.run(), false);
  assert.equal(f.requested.length, 0);
  assert.equal(f.chat.length, 0);
  f.configure(); f.bind(['analysis']);
  await call('resolve_task', { task_id: task.task_id, action: 'resume' });
  assert.equal(await f.run({ analysis: 0.7, testing: 0.9 }), true);
  let state = await call('resume_task', { task_id: task.task_id });
  assert.equal(state.automatic.status, 'blocked');
  assert.deepEqual(state.automatic.decision.selected, ['analysis', 'testing']);
  assert.equal(state.automatic.blocker.issues[0].field, 'roles.testing');
  assert.equal(f.chat.length, 0);
  assert.equal(f.requested.length, 1);
  assert.equal(f.requested[0].questions.development, undefined);
  f.bind(['analysis', 'testing']);
  writeFileSync(join(f.home, 'runners.json'), JSON.stringify({ [f.tree]: { check: { executable: process.execPath,
    args: ['-e', `fetch(${JSON.stringify(`${f.base}/fixture-menu`)}).then(r => { console.log('Local frontend HTTP ' + r.status); process.exitCode = r.ok ? 0 : 1; })`] } } }));
  await call('resolve_task', { task_id: task.task_id, action: 'resume' });
  // Simulate a stale claim from a worker that has exited. The new worker should reuse the decision.
  f.db.prepare("UPDATE automation SET status='running', owner=2147483647, claimed_at=0 WHERE task_id=?").run(task.task_id);
  await f.worker();
  state = await call('resume_task', { task_id: task.task_id });
  assert.equal(state.automatic.status, 'done', JSON.stringify(state.automatic.blocker));
  assert.equal(state.automatic.call_counts.router, 1);
  assert.equal(state.automatic.call_counts.analysis, 1);
  assert.equal(state.automatic.call_counts.testing, 1);
  assert.equal(state.automatic.checkout, null);
  assert.equal(state.events.at(-1).execution.exit_code, 0);
  assert.match(state.events.at(-1).evidence[0], /Local frontend HTTP 200/);
  assert.deepEqual(f.chat.map(body => body.model), ['analysis', 'testing']);
  assert.deepEqual(f.chatAuth, [`Bearer ${roleAuth}`, `Bearer ${roleAuth}`]);
  assert.equal((await call('submit_task', f.input)).task_id, task.task_id);
  assert.ok(!JSON.stringify(state).includes(auth));
  assert.ok(!JSON.stringify(state).includes(roleAuth));
});

test('a write task runs in a detached checkout and repairs one failed container test',
  { skip: !process.env.AI_ORCHESTRATOR_TEST_DOCKER }, async t => {
    const f = await fixture(t);
    f.configure(); f.bind(['analysis', 'development', 'testing']);
    const input = { ...f.input, goal: 'Update the menu status text.', mode: 'workspace_write' };
    const patch = (from, to) => `diff --git a/menu.txt b/menu.txt\n--- a/menu.txt\n+++ b/menu.txt\n@@ -1 +1 @@\n-${from}\n+${to}\n`;
    f.responses.push(analysisReport('The menu text needs updating.'), patch('configured menu host unavailable', 'needs correction'), 'Check the revised menu text.',
      patch('needs correction', 'menu ready'));
    writeFileSync(join(f.home, 'runners.json'), JSON.stringify({ [f.tree]: { test: {
      docker: process.env.AI_ORCHESTRATOR_TEST_DOCKER, image: 'nginx:1.27-alpine', executable: '/bin/grep', args: ['-Fx', 'menu ready', 'menu.txt'] } } }));
    const task = submitTask(f.db, f.home, input);
    await f.run({ development: 0.9 });
    const final = submitTask(f.db, f.home, input);
    const history = resumeTask(f.db, task.task_id);
    assert.equal(final.status, 'done', JSON.stringify({ blocker: final.blocker, evidence: history.events }));
    assert.deepEqual(final.decision.selected, ['analysis', 'development', 'testing']);
    assert.deepEqual(history.events.flatMap(event => event.execution ? [event.execution.exit_code] : []), [1, 0]);
    assert.equal(final.call_counts.development, 2);
    assert.equal(readFileSync(join(f.tree, 'menu.txt'), 'utf8'), 'configured menu host unavailable\n');
    assert.equal(readFileSync(join(final.checkout, 'menu.txt'), 'utf8').trim(), 'menu ready');
    assert.match(final.changes, /menu.txt/);
  });

test('failed patch is recoverable on the same task without repeating development', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis', 'development', 'testing']);
  f.responses.push(analysisReport('The menu text needs updating.'), 'An explanation instead of a patch.');
  const task = submitTask(f.db, f.home, { ...f.input, mode: 'workspace_write' });
  await f.run({ development: 0.9 });
  const call = await f.connect();
  const ref = { task_id: task.task_id };
  const failed = await call('continue_task', ref);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.blocker.code, 'invalid_patch');
  const hold = await call('continue_task', { ...ref, action: 'take_over_local' });
  const history = await call('resume_task', ref);
  const step = history.steps.find(s => s.phase === 'apply_patch');
  writeFileSync(join(hold.checkout, 'menu.txt'), 'menu ready\n');
  const evidence = readFileSync(join(hold.checkout, 'menu.txt'), 'utf8').trim();
  const record = { ...ref, step_id: step.id, action: 'complete_local', category: 'verified',
    idempotency_key: 'manual-repair', summary: 'Applied menu edit in task checkout', evidence: [evidence] };
  await call('record_progress', record);
  await call('record_progress', record);
  await f.run();
  const after = await call('resume_task', ref);
  assert.equal(after.automatic.call_counts.development, 1);
  assert.equal(after.steps.filter(s => s.phase === 'apply_patch').length, 1);
  assert.equal(after.steps.find(s => s.phase === 'apply_patch').status, 'done');
  assert.equal(after.events.filter(e => e.summary === record.summary).length, 1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM tasks').get().n, 1);
});

test('competing worker leaves an in-flight task alone and missing Go key produces zero requests', async t => {
  const f = await fixture(t);
  f.configure({ ...router, key_env: 'FIXTURE_UNSET_KEY' }); f.bind(['analysis']);
  const task = submitTask(f.db, f.home, f.input);
  await f.run();
  assert.equal(f.requested.length, 0);
  assert.equal(f.chat.length, 0);
  assert.equal(submitTask(f.db, f.home, f.input).blocker.issues[0].field, 'router.key_env');
  f.configure(); resolveTask(f.db, { ...task, action: 'resume' });
  let received, release;
  const entered = new Promise(resolve => { received = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const running = runOne(f.db, f.home, async () => {
    received(); await pending;
    return Response.json({ answers: Object.fromEntries(names.filter(n => n !== 'development').map(n => [n, { type: 'noul', noul: 0.1 }])) });
  });
  await entered;
  const second = openStore(f.home);
  try { assert.equal(await f.run({}, second), false); }
  finally { second.close(); release(); }
  await running;
  assert.deepEqual(f.chat.map(c => c.model), ['analysis']);
  assert.deepEqual(submitTask(f.db, f.home, f.input).decision.selected, ['analysis']);
});

test('an unusable decision can only be resent with the original call-specific approval', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis']);
  const { task_id } = submitTask(f.db, f.home, f.input);
  await runOne(f.db, f.home, async () => Response.json({ answers: {} }));
  const call_id = resumeTask(f.db, task_id).unknown_calls[0].call_id;
  assert.throws(() => resolveTask(f.db, { task_id, action: 'resume' }), { code: 'invalid_transition' });
  const approve = { task_id, action: 'retry_call', call_id, user_authorization: `RETRY ${call_id}` };
  assert.throws(() => resolveTask(f.db, { ...approve, user_authorization: 'yes' }), { code: 'authorization_required' });
  resolveTask(f.db, approve);
  await f.run();
  const final = submitTask(f.db, f.home, f.input);
  assert.equal(final.call_counts.router, 2);
  assert.equal(final.status, 'done', JSON.stringify(final.blocker));
  assert.equal(resolveTask(f.db, approve).status, 'done');
});

test('analysis reads repository evidence and gives a cited conclusion on one task', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis']);
  const settings = JSON.parse(readFileSync(f.configFile, 'utf8'));
  settings.roles.analysis.evidence_worktrees = [f.tree];
  writeFileSync(f.configFile, JSON.stringify(settings));
  const task = submitTask(f.db, f.home, f.input);
  f.responses.push(JSON.stringify({ outcome: 'need_evidence', requests: [{ kind: 'read_file', path: 'menu.txt' }] }),
    JSON.stringify({ outcome: 'analysis_complete', conclusion: 'The tracked file identifies an unavailable host.', evidence_refs: ['E1-1'], hypotheses: [], open_questions: [] }));
  await f.run({ analysis: 0.9 });
  const result = resumeTask(f.db, task.task_id);
  assert.equal(result.closed, true);
  assert.equal(result.report.conclusion, 'The tracked file identifies an unavailable host.');
  assert.deepEqual(result.steps.map(step => step.phase), ['router', 'analysis']);
  assert.equal(result.calls.filter(call => call.role === 'analysis').length, 2);
  assert.match(JSON.stringify(f.chat[1]), /configured menu host unavailable/);
});

test('planning-only output cannot complete automatic analysis', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis']);
  const task = submitTask(f.db, f.home, f.input);
  f.responses.push('First inspect the repository, then provide a conclusion.');
  await f.run({ analysis: 0.9 });
  const result = submitTask(f.db, f.home, f.input);
  assert.equal(result.task_id, task.task_id);
  assert.equal(result.status, 'failed');
  assert.equal(result.blocker.code, 'analysis_result_invalid');
  assert.equal(resumeTask(f.db, task.task_id).closed, false);
});

test('a safe rejection is persisted and retried by a reopened worker on the same stage', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis']);
  const input = submit.parse({ ...f.input, retry_policy: { max_attempts: 3, base_delay_ms: 60_000 } });
  const task = submitTask(f.db, f.home, input);
  await runOne(f.db, f.home, async () => new Response(null, { status: 429 }));
  const waiting = submitTask(f.db, f.home, input);
  assert.equal(waiting.status, 'retry_waiting');
  assert.ok(waiting.next_retry_at > Date.now());
  const connection = openStore(f.home);
  try {
    assert.equal(await f.run({ analysis: 0.9 }, connection), false);
    const retry = { task_id: task.task_id, action: 'retry_now', call_id: waiting.blocker.call_id };
    assert.equal(resolveTask(connection, retry).status, 'queued');
    assert.equal(resolveTask(connection, retry).status, 'queued');
    assert.equal(await f.run({ analysis: 0.9 }, connection), true);
    const result = resumeTask(connection, task.task_id);
    assert.equal(result.closed, true);
    assert.deepEqual(result.calls.filter(call => call.role === 'router').map(call => call.attempt_no), [1, 2]);
    assert.equal(result.calls[1].retry_of_call_id, retry.call_id);
    assert.equal(resolveTask(connection, retry).status, 'done');
  } finally { connection.close(); }
});

test('a due retry resumes automatically without an action from the caller', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis']);
  const input = submit.parse({ ...f.input, retry_policy: { max_attempts: 2, base_delay_ms: 0 } });
  const task = submitTask(f.db, f.home, input);
  await runOne(f.db, f.home, async () => new Response(null, { status: 429 }));
  assert.equal(submitTask(f.db, f.home, input).status, 'retry_waiting');
  await f.worker();
  const history = resumeTask(f.db, task.task_id);
  assert.equal(history.closed, true);
  assert.equal(history.calls.filter(call => call.role === 'router').length, 2);
  assert.equal(history.events.filter(event => event.category === 'user_approval').length, 0);
});

test('required children gate the original parent and retain their origin', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis']);
  const root = submitTask(f.db, f.home, f.input);
  const routerStep = resumeTask(f.db, root.task_id).steps[0].id;
  const input = submit.parse({ ...f.input, idempotency_key: 'child', parent_task_id: root.task_id,
    parent_step_id: routerStep, relation: 'analysis_child' });
  const child = submitTask(f.db, f.home, input);
  assert.equal(child.root_task_id, root.task_id);
  assert.equal(submitTask(f.db, f.home, f.input).status, 'waiting_on_child');
  await f.run({ analysis: 0.9 });
  assert.equal(submitTask(f.db, f.home, input).status, 'done');
  assert.equal(submitTask(f.db, f.home, f.input).status, 'queued');
  await f.run({ analysis: 0.9 });
  const result = resumeTask(f.db, root.task_id);
  assert.equal(result.closed, true);
  assert.equal(result.children[0].task_id, child.task_id);
  assert.equal(result.children[0].parent_step_id, routerStep);
});

test('an analysis model can delegate a child and finish after receiving its result', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis']);
  const task = submitTask(f.db, f.home, f.input);
  f.responses.push(JSON.stringify({ outcome: 'need_child', title: 'Review menu configuration', goal: 'Identify the configured behavior.' }),
    analysisReport('The child identified the configured behavior.'), analysisReport('The parent integrated the child conclusion.'));
  await f.run({ analysis: 0.9 });
  const waiting = submitTask(f.db, f.home, f.input);
  assert.equal(waiting.status, 'waiting_on_child');
  assert.equal(waiting.children.length, 1);
  assert.equal(waiting.children[0].parent_step_id, resumeTask(f.db, task.task_id).steps[1].id);
  await f.run({ analysis: 0.9 });
  await f.run({ analysis: 0.9 });
  const result = resumeTask(f.db, task.task_id);
  assert.equal(result.closed, true);
  assert.equal(result.children[0].status, 'done');
  assert.equal(result.report.conclusion, 'The parent integrated the child conclusion.');
  assert.match(JSON.stringify(f.chat.at(-1)), /The child identified the configured behavior/);
});

test('analysis, development, patch and local verification remain one continuous task', async t => {
  const f = await fixture(t);
  f.configure(); f.bind(['analysis', 'development', 'testing']);
  const input = { ...f.input, mode: 'workspace_write' };
  const patch = `diff --git a/menu.txt b/menu.txt\n--- a/menu.txt\n+++ b/menu.txt\n@@ -1 +1 @@\n-configured menu host unavailable\n+menu ready\n`;
  f.responses.push(JSON.stringify({ outcome: 'analysis_complete', conclusion: 'The menu text is unavailable.', evidence_refs: [], hypotheses: [], open_questions: [] }), patch);
  // Node plays the configured container CLI in this fixture and validates the actual checkout.
  writeFileSync(join(f.tree, 'run'), `process.exit(process.argv.includes('--network=none') && require('fs').readFileSync('menu.txt', 'utf8').trim() === 'menu ready' ? 0 : 1);`);
  execFileSync('git', ['-C', f.tree, 'add', 'run']);
  execFileSync('git', ['-C', f.tree, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Add fixture runner']);
  writeFileSync(join(f.home, 'runners.json'), JSON.stringify({ [f.tree]: { test: {
    docker: process.execPath, image: 'fixture:local', executable: '/bin/check' } } }));
  const task = submitTask(f.db, f.home, { ...input, acceptance_criteria: ['The checked out menu says menu ready.'] });
  await f.run({ development: 0.9 });
  const result = submitTask(f.db, f.home, { ...input, acceptance_criteria: ['The checked out menu says menu ready.'] });
  assert.equal(result.task_id, task.task_id);
  assert.equal(result.status, 'done', JSON.stringify(result.blocker));
  const history = resumeTask(f.db, task.task_id);
  assert.deepEqual(history.steps.map(step => step.phase), ['router', 'analysis', 'development', 'apply_patch', 'testing', 'run_tests']);
  assert.equal(history.steps.at(-1).status, 'done');
  assert.equal(history.calls.filter(call => call.role === 'development').length, 1);
  assert.equal(readFileSync(join(result.checkout, 'menu.txt'), 'utf8').trim(), 'menu ready');
});

test('setup creates a local template and preserves configured roles and credentials', async t => {
  const f = await fixture(t);
  // The Node executable substitutes for the CLI. A preload intercepts the CLI arguments in the setup process.
  const preload = join(f.home, 'mock-codex.cjs');
  writeFileSync(preload, `const child=require('node:child_process'); const old=child.spawnSync;
    child.spawnSync=(exe,args,opts)=>exe==='fixture-codex' ? {status:args[1]==='get'?1:0} : old(exe,args,opts);
    require('node:module').syncBuiltinESMExports();`);
  const run = (args, input = '') => {
    const r = spawnSync(process.execPath, ['--require', preload, bin('setup'), ...args, '--worktree', f.tree],
      { encoding: 'utf8', input, env: { ...process.env, ...f.env, AI_ORCHESTRATOR_CODEX: 'fixture-codex' } });
    assert.ok(!r.stdout.includes(auth));
    assert.ok(!r.stdout.includes(roleAuth));
    return r;
  };
  const installed = run(['install', '--skip-model-config']);
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, /MCP registered. Model configuration pending/);
  assert.ok(installed.stdout.includes(f.configFile));
  assert.ok(!installed.stdout.includes(f.roleFile));
  assert.equal(run(['check']).status, 1);
  assert.equal(run(['configure']).status, 0);
  const template = JSON.parse(readFileSync(f.configFile, 'utf8'));
  assert.equal(template.router.key_env, 'OPENCODE_GO_API_KEY');
  assert.deepEqual(Object.keys(template.roles.analysis), ['base_url', 'api_key', 'model']);
  assert.equal(template.roles.analysis.api_key, '');
  f.configure(); f.bind(['analysis']);
  const before = readFileSync(f.configFile, 'utf8');
  assert.equal(run(['configure']).status, 0);
  assert.equal(readFileSync(f.configFile, 'utf8'), before);
  assert.equal(run(['check']).status, 0);
});

test('development receives authorized evidence, repair rounds get test output, fenced patches apply, and cancel/dismiss unblock parents', async t => {
  const f = await fixture(t);
  f.configure();
  const port = new URL(f.base).port;
  writeFileSync(f.configFile, JSON.stringify({
    router,
    roles: {
      analysis: { base_url: `http://127.0.0.1:${port}/v1`, api_key: roleAuth, model: 'analysis', evidence_worktrees: [f.tree] },
      development: { base_url: `http://127.0.0.1:${port}/v1`, api_key: roleAuth, model: 'development', evidence_worktrees: [f.tree] },
      testing: { base_url: `http://127.0.0.1:${port}/v1`, api_key: roleAuth, model: 'testing' }
    }
  }));
  const runnerKey = process.platform === 'win32' ? f.tree.toLowerCase() : f.tree;
  writeFileSync(join(f.home, 'runners.json'), JSON.stringify({
    [runnerKey]: { test: { docker: process.execPath, image: 'fixture:local', executable: '/bin/check' } }
  }));
  writeFileSync(join(f.tree, 'run'), `const text = require('fs').readFileSync('menu.txt', 'utf8').trim();
    if (text !== 'menu ready') { console.error('expected menu ready but saw ' + text); process.exit(1); }`);
  execFileSync('git', ['-C', f.tree, 'add', 'run']);
  execFileSync('git', ['-C', f.tree, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Add fixture test']);

  const patch = (from, to) => '```diff\n' + `diff --git a/menu.txt b/menu.txt\n--- a/menu.txt\n+++ b/menu.txt\n@@ -1 +1 @@\n-${from}\n+${to}\n` + '```';
  f.responses.push(
    JSON.stringify({ outcome: 'need_evidence', requests: [{ kind: 'read_file', path: 'menu.txt' }] }),
    JSON.stringify({ outcome: 'analysis_complete', conclusion: 'menu.txt needs menu ready.', evidence_refs: ['E1-1'], hypotheses: [], open_questions: [] }),
    patch('configured menu host unavailable', 'intermediate'),
    'Verify menu.txt.',
    patch('intermediate', 'menu ready')
  );
  const task = submitTask(f.db, f.home, { ...f.input, mode: 'workspace_write' });
  await f.run({ analysis: 0.9, development: 0.9, testing: 0.9 });
  const history = resumeTask(f.db, task.task_id);
  assert.equal(history.closed, true);
  const devCalls = f.chat.filter(req => req.model === 'development');
  assert.equal(devCalls.length, 2);
  assert.match(devCalls[0].messages[1].content, /configured menu host unavailable/);
  assert.match(devCalls[1].messages[1].content, /expected menu ready but saw intermediate/);

  // Failed child task can be dismissed by resuming parent, and tasks can be cancelled cleanly.
  const parent = submitTask(f.db, f.home, { ...f.input, idempotency_key: 'parent-dismiss' });
  const routerStep = resumeTask(f.db, parent.task_id).steps[0].id;
  const child = submitTask(f.db, f.home, {
    ...f.input, idempotency_key: 'failing-child', parent_task_id: parent.task_id, parent_step_id: routerStep, relation: 'analysis_child'
  });
  f.responses.push('not-valid-json');
  await f.run({ analysis: 0.9 });
  assert.equal(submitTask(f.db, f.home, { ...f.input, idempotency_key: 'parent-dismiss' }).blocker.code, 'child_blocked');
  const resumedParent = resolveTask(f.db, { task_id: parent.task_id, action: 'resume' });
  assert.equal(resumedParent.status, 'queued');
  const cancelledChild = resolveTask(f.db, { task_id: child.task_id, action: 'cancel' });
  assert.equal(cancelledChild.status, 'failed');
  assert.equal(cancelledChild.blocker.code, 'cancelled');
  await f.run({ analysis: 0.9 });
  assert.equal(resumeTask(f.db, parent.task_id).closed, true);
});
