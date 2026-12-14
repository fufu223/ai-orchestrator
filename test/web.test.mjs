import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openStore } from '../dist/database.js';
import { runOne, submitTask } from '../dist/automation.js';
import { createTask, recordProgress } from '../dist/tasks.js';
import { submit } from '../dist/contract.js';
import { startWebServer } from '../dist/web/server.js';

const serverFile = fileURLToPath(new URL('../dist/server.js', import.meta.url));
const router = { provider: 'opencode-go', model: 'jev-1.14', key_env: 'FIXTURE_JEV_KEY' };
const routerAuth = 'fixture-router-credential';
const roleKey = 'fixture-role-credential';
const nodeExe = process.execPath;

function git(tree, ...args) {
  return execFileSync('git', ['-C', tree, ...args], { stdio: 'pipe' });
}
function repoFixture(root) {
  const tree = join(root, 'repo');
  mkdirSync(tree);
  git(tree, 'init', '-b', 'main');
  writeFileSync(join(tree, 'README.md'), 'fixture\n');
  git(tree, 'add', 'README.md');
  git(tree, '-c', 'user.name=Example', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');
  return tree;
}
async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function waitFor(check, timeout = 8000) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error('Timed out waiting for the monitor condition.');
    await new Promise(resolve => setTimeout(resolve, 60));
  }
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'orchestrator-web-'));
  const tree = repoFixture(root);
  const home = join(root, 'home');
  mkdirSync(home);
  const model = { mode: 'ok', release: null, requests: [] };
  const http = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    model.requests.push(raw ? JSON.parse(raw) : {});
    if (model.mode === 'hold') await new Promise(resolve => { model.release = resolve; });
    if (model.mode === 'stream-hold') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': connected\n\n');
      await new Promise(resolve => { model.release = resolve; });
      res.write('data: {"choices":[{"delta":{"content":"partial output"}}]}\n\n');
      await new Promise(resolve => { model.release = resolve; });
      return res.end();
    }
    if (model.mode === 'stream-ok') {
      const content = JSON.stringify({ outcome: 'analysis_complete', conclusion: 'Streamed result.', evidence_refs: [], hypotheses: [], open_questions: [] });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    }
    if (model.mode === 'error') { res.writeHead(503); return res.end('temporarily unavailable'); }
    if (model.mode === 'invalid-json') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ choices: [{ message: { content: 'not valid json' } }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }));
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      choices: [{ message: { content: raw.includes('Perform the requested analysis') ? JSON.stringify({ outcome: 'analysis_complete', conclusion: 'Mock result for the fixture.', evidence_refs: [], hypotheses: [], open_questions: [] }) : 'Mock result for the fixture.' } }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }
    }));
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${http.address().port}`;
  const db = openStore(home);
  const previousKey = process.env.FIXTURE_JEV_KEY;
  process.env.FIXTURE_JEV_KEY = routerAuth;
  const servers = [];
  const clients = [];
  const configure = ({ models = ['analysis'], extra = {} } = {}) => {
    const roles = {};
    for (const modelName of models) {
      roles[modelName] = {
        base_url: `${base}/v1`, api_key: roleKey, model: `mock-${modelName}`
      };
    }
    writeFileSync(join(home, 'config.json'), JSON.stringify({ router, roles, ...extra }));
  };
  t.after(async () => {
    if (previousKey === undefined) delete process.env.FIXTURE_JEV_KEY;
    else process.env.FIXTURE_JEV_KEY = previousKey;
    await Promise.allSettled(clients.map(client => client.close()));
    await Promise.allSettled(servers.map(server => server.close()));
    db.close();
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const send = (scores = {}) => async (url, init) => {
    assert.equal(url, 'https://opencode.ai/inference/go/systemone/v1/systemone');
    assert.equal(init.headers.Authorization, `Bearer ${routerAuth}`);
    const body = JSON.parse(init.body);
    return Response.json({
      answers: Object.fromEntries(Object.keys(body.questions).map(role => [role, { type: 'noul', noul: scores[role] ?? 0.02 }])),
      usage: { input_tokens: 12, output_tokens: 3 }
    });
  };
  const submitInput = (changes = {}) => submit.parse({
    title: 'Fixture monitor task', goal: 'Verify the local monitor against real task storage.',
    worktree: tree, constraints: ['local only'], acceptance_criteria: ['Show the real lifecycle.'],
    mode: 'read_only', idempotency_key: `monitor-${Math.random().toString(16).slice(2)}`, ...changes
  });
  const submitTaskWith = input => submitTask(db, home, input);
  const run = (scores = { analysis: 0.9 }) => runOne(db, home, send(scores));
  const runner = (exitCode) => {
    const snapshot = JSON.parse(String(db.prepare('SELECT snapshot FROM tasks ORDER BY rowid DESC LIMIT 1').get().snapshot));
    writeFileSync(join(home, 'runners.json'), JSON.stringify({
      [snapshot.root]: { check: { executable: nodeExe, args: ['-e', `process.exit(${exitCode})`], timeout_ms: 30000 } }
    }));
  };
  const web = async (options = {}) => {
    const server = await startWebServer(db, home, { ...options, port: 0 });
    servers.push(server);
    const call = async (path, init) => {
      const response = await fetch(server.url + path, init);
      const body = await response.json().catch(() => null);
      return { status: response.status, body, headers: response.headers };
    };
    return { server, call };
  };
  const startMCP = async (env = {}) => {
    const transport = new StdioClientTransport({ command: nodeExe, args: [serverFile], stderr: 'pipe',
      env: { ...process.env, AI_ORCHESTRATOR_HOME: home, ...env } });
    let stderr = '';
    transport.stderr.on('data', chunk => { stderr += chunk.toString(); });
    const client = new Client({ name: 'web-fixture', version: '1' });
    await client.connect(transport);
    clients.push(client);
    return { client, stderr: () => stderr };
  };
  return { root, tree, home, db, base, model, configure, send, submitInput, submitTaskWith, run, runner, web, startMCP, clients };
}

test('monitor reflects a finished automatic task with JEV decision, routes and local verification', async t => {
  const f = await fixture(t);
  f.configure({ models: ['analysis', 'testing'] });
  const task = f.submitTaskWith(f.submitInput());
  f.runner(0);
  assert.equal(await f.run({ analysis: 0.91, testing: 0.74 }), true);
  const { call } = await f.web();
  const list = await call('/api/tasks');
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 1);
  assert.equal(list.body.tasks[0].id, task.task_id);
  assert.equal(list.body.tasks[0].status, 'done');
  const detail = await call(`/api/tasks/${task.task_id}`);
  assert.equal(detail.status, 200);
  const data = detail.body;
  assert.equal(data.task.status, 'done');
  assert.ok(data.task.created > 0 && data.task.updated >= data.task.created);
  assert.deepEqual(data.jev.decision.selected, ['analysis', 'testing']);
  assert.equal(data.jev.decision.scores.analysis, 0.91);
  assert.equal(data.jev.router.status, 'done');
  assert.equal(data.jev.router.model, 'jev-1.14');
  assert.deepEqual(data.lifecycle.map(node => node.phase), ['router', 'analysis', 'testing', 'run_tests']);
  const analysis = data.lifecycle.find(node => node.phase === 'analysis');
  assert.equal(analysis.status, 'done');
  assert.equal(analysis.model, 'mock-analysis');
  assert.equal(analysis.provider, 'analysis');
  assert.equal(analysis.calls.length, 1);
  const runner = data.lifecycle.find(node => node.phase === 'run_tests');
  assert.equal(runner.status, 'done');
  assert.equal(runner.events.length, 1);
  assert.equal(runner.events[0].execution.exit_code, 0);
  assert.equal(data.worker.checkout, null);
  assert.equal(data.stats.unknown, 0);
  assert.equal(data.task.worktree.root.length > 0, true);
  assert.equal(JSON.stringify(data).includes(roleKey), false);
});

test('a blocked unknown call and its safe diagnostic are visible without a retry guess', async t => {
  const f = await fixture(t);
  f.configure({ models: ['analysis'] });
  f.model.mode = 'error';
  const task = f.submitTaskWith(f.submitInput());
  await f.run({ analysis: 0.9 });
  const { call } = await f.web();
  const response = await call(`/api/tasks/${task.task_id}`);
  const data = response.body;
  assert.equal(data.task.status, 'blocked');
  assert.equal(data.blocker.code, 'unknown_call');
  assert.equal(data.blocker.retryable, true);
  const analysis = data.lifecycle.find(node => node.phase === 'analysis');
  assert.equal(analysis.status, 'blocked');
  assert.equal(analysis.calls[0].status, 'unknown');
  assert.equal(analysis.calls[0].diagnostic.code, 'upstream_error');
  assert.equal(analysis.calls[0].diagnostic.http_status, 503);
  assert.equal(analysis.calls[0].retryable, true);
  assert.equal(data.stats.unknown, 1);
  assert.equal(JSON.stringify(data).includes(roleKey), false);
});

test('the monitor shows live model progress and an interrupted response blocks only its task', async t => {
  const f = await fixture(t);
  const role = { base_url: f.base + '/v1', api_key: roleKey, model: 'fixture' };
  f.configure({ extra: { roles: { analysis: { ...role, stream: true } } } });
  const task = f.submitTaskWith(f.submitInput());
  f.model.mode = 'stream-hold';
  const { server, call } = await f.web();
  const path = `/api/tasks/${task.task_id}`;
  const detail = async () => (await call(path)).body;
  const processing = f.run();
  try {
    await waitFor(() => f.model.release);
    const waiting = (await detail()).lifecycle[1].calls[0];
    assert.equal(waiting.progress_state, 'waiting');
    assert.equal(waiting.last_progress_at, null);
    f.model.release();
    await waitFor(async () => (await detail()).lifecycle[1].calls[0].last_progress_at);
    const streaming = (await detail()).lifecycle[1].calls[0];
    assert.equal(streaming.progress_state, 'streaming');
    f.model.release();
    await processing;
    const blocked = await detail();
    assert.equal(blocked.task.status, 'blocked');
    assert.equal(blocked.blocker.code, 'unknown_call');
    assert.equal(blocked.lifecycle[1].calls[0].diagnostic.code, 'stream_incomplete');
    assert.equal(blocked.lifecycle[1].calls[0].result, null);
    assert.equal(blocked.lifecycle[1].calls[0].last_progress_at, streaming.last_progress_at);
    f.model.mode = 'ok';
    f.configure({ extra: { roles: { analysis: role } } });
    const next = f.submitTaskWith(f.submitInput({ title: 'Next queued task' }));
    assert.equal(await f.run(), true);
    assert.equal((await call(`/api/tasks/${next.task_id}`)).body.task.status, 'done');
    assert.equal(f.model.requests.length, 2);

    f.model.mode = 'stream-ok';
    const call_id = blocked.blocker.call_id;
    const retried = await call(`${path}/actions`, {
      method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'retry_call', call_id, user_authorization: `RETRY ${call_id}` })
    });
    assert.equal(retried.status, 200);
    assert.equal(await f.run(), true);
    const doneDetail = await detail();
    assert.equal(doneDetail.task.status, 'done');
    const doneCall = doneDetail.lifecycle[1].calls.at(-1);
    assert.equal(doneCall.stream, true);
    assert.equal(typeof doneCall.first_token_ms, 'number');
    assert.ok(doneCall.first_token_ms >= 0);
    assert.equal(f.model.requests.length, 3);
    assert.equal(f.model.requests.at(-1).stream, true);
  } finally {
    f.model.mode = 'ok';
    f.model.release?.();
  }
});

test('monitor actions confirm an unknown attempt and show the same phase completed after retry', async t => {
  const f = await fixture(t);
  f.configure();
  f.model.mode = 'error';
  const task = f.submitTaskWith(f.submitInput());
  await f.run();
  const { server, call } = await f.web();
  const path = `/api/tasks/${task.task_id}`;
  const before = (await call(path)).body;
  const call_id = before.blocker.call_id;
  const post = (body, origin = server.url) => call(`${path}/actions`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body)
  });
  assert.equal((await post({ action: 'retry_now', call_id })).status, 400);
  assert.equal((await post({ action: 'retry_call', call_id, user_authorization: `RETRY ${call_id}` }, 'http://example.invalid')).status, 403);
  assert.equal((await post({ action: 'retry_call', call_id, user_authorization: 'yes' })).status, 403);
  assert.equal(f.model.requests.length, 1);
  f.model.mode = 'ok';
  assert.equal((await post({ action: 'retry_call', call_id, user_authorization: `RETRY ${call_id}` })).status, 200);
  await f.run();
  const after = (await call(path)).body;
  assert.equal(after.task.status, 'done');
  assert.equal(after.task.current_step, null);
  assert.equal(after.task.steps_done, after.task.steps_total);
  assert.equal(after.lifecycle[1].status, 'done');
  assert.equal(after.lifecycle[1].calls[1].retry_of_call_id, call_id);
  assert.equal(after.report.outcome, 'analysis_complete');
});

test('monitor explains failures and blockers in Chinese by default', () => {
  const source = readFileSync(fileURLToPath(new URL('../web/app.js', import.meta.url)), 'utf8');
  assert.match(source, /upstream_error: \['模型供应商未返回可用响应/);
  assert.match(source, /invalid_patch: \['开发模型返回的内容不是可应用的 Git 统一差异补丁/);
  assert.match(source, /任务异常原因/);
  assert.match(source, /stepDescription\(node\.phase, node\.description\)/);
  assert.doesNotMatch(source, /RETRY \$\{esc\(blocker\.call_id\)\}/);
});

test('a failed local verification is reported with its exit code and command', async t => {
  const f = await fixture(t);
  f.configure({ models: ['analysis', 'testing'] });
  const task = f.submitTaskWith(f.submitInput());
  f.runner(1);
  await f.run({ testing: 0.93 });
  const { call } = await f.web();
  const data = (await call(`/api/tasks/${task.task_id}`)).body;
  assert.equal(data.task.status, 'failed');
  assert.equal(data.blocker.code, 'tests_failed');
  const runner = data.lifecycle.find(node => node.phase === 'run_tests');
  assert.equal(runner.events.length, 1);
  assert.equal(runner.events[0].execution.exit_code, 1);
  assert.equal(runner.events[0].execution.command.includes('process.exit(1)'), true);
  assert.equal(data.worker.automatic, true);
});

test('the monitor updates while a worker is running and keeps history across a restart', async t => {
  const f = await fixture(t);
  f.configure({ models: ['analysis'] });
  const task = f.submitTaskWith(f.submitInput());
  f.model.mode = 'hold';
  const running = f.run({ analysis: 0.9 });
  const { call } = await f.web();
  const live = await waitFor(async () => {
    const data = (await call(`/api/tasks/${task.task_id}`)).body;
    return data?.task?.status === 'running' && data.lifecycle.some(node => node.status === 'running') ? data : null;
  });
  const liveAnalysis = live.lifecycle.find(node => node.phase === 'analysis');
  assert.equal(liveAnalysis.status, 'running');
  assert.equal(liveAnalysis.calls[0].status, 'running');
  await waitFor(() => f.model.release ? true : null);
  f.model.mode = 'ok';
  f.model.release();
  f.model.release = null;
  assert.equal(await running, true);
  const finished = await waitFor(async () => {
    const data = (await call(`/api/tasks/${task.task_id}`)).body;
    return data?.task?.status === 'done' ? data : null;
  });
  assert.equal(finished.lifecycle.find(node => node.phase === 'analysis').status, 'done');
  // A second connection to the same SQLite database simulates a restarted monitor.
  const restarted = openStore(f.home);
  try {
    const again = await startWebServer(restarted, f.home, { port: 0 });
    const response = await fetch(again.url + `/api/tasks/${task.task_id}`);
    const body = await response.json();
    assert.equal(body.task.status, 'done');
    assert.equal(body.lifecycle.find(node => node.phase === 'analysis').calls.length, 1);
    await again.close();
  } finally {
    restarted.close();
  }
});

test('concurrent local writers never block monitor reads', async t => {
  const f = await fixture(t);
  f.configure({ models: ['analysis'] });
  const manual = createTask(f.db, {
    title: 'Manual fixture task', goal: 'Exercise concurrent reads and writes.', worktree: f.tree,
    first_step: { kind: 'local', description: 'Record observations' }
  });
  const writer = openStore(f.home);
  const { call } = await f.web();
  try {
    const [reads] = await Promise.all([
      Promise.all(Array.from({ length: 40 }, () => call('/api/tasks'))),
      (async () => {
        for (let index = 0; index < 25; index++) {
          recordProgress(writer, {
            task_id: manual.task_id, step_id: manual.step_id, idempotency_key: `observation-${index}`,
            action: 'note', category: 'observation', summary: `concurrent observation ${index}`, evidence: ['fixture']
          });
        }
      })()
    ]);
    for (const response of reads) {
      assert.equal(response.status, 200);
      assert.ok(Array.isArray(response.body.tasks));
    }
    const detail = await call(`/api/tasks/${manual.task_id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.events.length, 25);
  } finally {
    writer.close();
  }
});

test('embedded monitor keeps MCP STDIO working and only reports on stderr', async t => {
  const f = await fixture(t);
  const port = await freePort();
  const mcp = await f.startMCP({ AI_ORCHESTRATOR_WEB: '1', AI_ORCHESTRATOR_WEB_PORT: String(port) });
  const tools = await mcp.client.listTools();
  assert.deepEqual(tools.tools.map(tool => tool.name).sort(),
    ['continue_task', 'create_task', 'delegate_model', 'find_tasks', 'record_progress', 'resolve_task', 'resume_task', 'start_workflow', 'submit_task']);
  const created = await mcp.client.callTool({ name: 'create_task', arguments: {
    title: 'STDIO fixture task', goal: 'Check the same process serves MCP and the monitor.', worktree: f.tree,
    first_step: { kind: 'local', description: 'Read the monitor' }
  } });
  const taskId = JSON.parse(created.content[0].text).task_id;
  assert.ok(taskId);
  const health = await waitFor(async () => {
    try { const response = await fetch(`http://127.0.0.1:${port}/api/health`); return response.ok ? response.json() : null; }
    catch { return null; }
  });
  assert.equal(health.ok, true);
  const list = await (await fetch(`http://127.0.0.1:${port}/api/tasks`)).json();
  assert.equal(list.tasks[0].id, taskId);
  await waitFor(async () => mcp.stderr().includes(`http://127.0.0.1:${port}`));
  assert.match(mcp.stderr(), /AI Orchestrator monitor: http:\/\/127\.0\.0\.1:\d+/);
});

test('monitor is loopback-only, read-only, redacts stored secrets and rejects host drift', async t => {
  const f = await fixture(t);
  const manual = createTask(f.db, {
    title: 'Redaction fixture', goal: 'Check monitor safety.', worktree: f.tree,
    first_step: { kind: 'local', description: 'Record a secret' }
  });
  const secret = 'sk-abcdefghijklmnop123456';
  f.db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result)
    VALUES(?,?,?,?,'observation',?,'[]','{}')`).run('99999999-9999-4999-8999-999999999999', manual.task_id, manual.step_id, 'hash', `unexpected ${secret}`);
  const { server, call } = await f.web();
  const index = await fetch(server.url + '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(index.headers.get('x-content-type-options'), 'nosniff');
  const detail = await call(`/api/tasks/${manual.task_id}`);
  assert.equal(JSON.stringify(detail.body).includes(secret), false);
  assert.equal(JSON.stringify(detail.body).includes('[REDACTED]'), true);
  const posted = await call('/api/tasks', { method: 'POST' });
  assert.equal(posted.status, 405);
  const missing = await call('/api/tasks/00000000-0000-4000-8000-000000000000');
  assert.equal(missing.status, 404);
  await assert.rejects(startWebServer(f.db, f.home, { host: '0.0.0.0', port: 0 }), /loopback/);
});

test('environment detects a real idle worker in the same store and shows when it exits', async t => {
  const f = await fixture(t);
  f.configure();
  const { call } = await f.web();
  assert.equal((await call('/api/environment')).body.worker.state, 'not_seen');
  const workerFile = fileURLToPath(new URL('../dist/worker.js', import.meta.url));
  const worker = spawn(nodeExe, [workerFile], { env: { ...process.env, AI_ORCHESTRATOR_HOME: f.home }, stdio: 'ignore' });
  const exited = new Promise(resolve => worker.once('exit', resolve));
  try {
    const online = await waitFor(async () => {
      const response = await call('/api/environment');
      return response.body.worker.online ? response.body : null;
    });
    assert.equal(online.worker.instances[0].pid, worker.pid);
    assert.equal(online.worker.queued, 0);
    assert.equal((await call('/api/health')).body.worker.state, 'online');
  } finally {
    worker.kill();
    await exited;
  }
  const offline = await call('/api/environment');
  assert.equal(offline.body.worker.online, 0);
  assert.ok(offline.body.worker.last_seen);

  const { client } = await f.startMCP();
  const response = await client.callTool({ name: 'submit_task', arguments: f.submitInput() });
  assert.equal(response.isError, undefined);
  const submitted = JSON.parse(response.content[0].text);
  assert.equal(submitted.status, 'queued');
  assert.equal(submitted.worker.online, 0);
  assert.match(submitted.notice, /启动后会处理原任务，无需重新提交/);
  const detail = await call(`/api/tasks/${submitted.task_id}`);
  assert.equal(detail.body.task.status, 'queued');
  assert.equal(detail.body.worker.availability.online, 0);
});

test('environment tests saved connections once per effective route and preserves individual failures', async t => {
  const f = await fixture(t);
  const roleConfig = { base_url: f.base + '/v1', api_key: roleKey, model: 'shared' };
  const configure = (model = 'shared') => f.configure({ extra: { roles: {
    analysis: { ...roleConfig, model }, review: { ...roleConfig, auth: 'bearer' }
  } } });
  configure();
  let jevCalls = 0;
  const { server, call } = await f.web({ environmentTransport: { router: async (_url, init) => {
    jevCalls++;
    assert.equal(init.headers.Authorization, `Bearer ${routerAuth}`);
    assert.deepEqual(Object.keys(JSON.parse(init.body).questions), ['analysis']);
    return new Response(routerAuth, { status: 429 });
  } } });
  const body = JSON.stringify({ targets: ['router', 'analysis', 'review', 'development'] });
  const post = origin => call('/api/environment/test', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body });
  const target = (data, id) => data.targets.find(item => item.id === id);
  const before = await call('/api/environment');
  assert.equal(before.body.targets.length, 6);
  assert.equal(target(before.body, 'analysis').result, null);
  assert.equal(f.model.requests.length + jevCalls, 0);
  assert.equal((await post('http://localhost')).status, 403);
  const tested = await post(server.url);
  assert.equal(tested.status, 200);
  assert.equal(f.model.requests.length, 1);
  assert.equal(jevCalls, 1);
  assert.equal(target(tested.body, 'analysis').result.status, 'passed');
  assert.deepEqual(target(tested.body, 'review').result.shared_with, ['analysis']);
  assert.match(target(tested.body, 'router').result.message, /429/);
  assert.equal(target(tested.body, 'development').result, null);
  assert.equal(JSON.stringify(tested.body).includes(roleKey) || JSON.stringify(tested.body).includes(routerAuth), false);
  assert.equal(f.db.prepare('SELECT count(*) AS total FROM tasks').get().total, 0);
  configure('changed');
  const changed = await call('/api/environment');
  assert.equal(target(changed.body, 'analysis').result, null);
  assert.equal(target(changed.body, 'review').result.status, 'passed');
});

test('health summarizes recent exceptions and task statuses', async t => {
  const f = await fixture(t);
  f.configure();
  const queued = f.submitTaskWith(f.submitInput({ title: 'Queued' }));
  const blocked = f.submitTaskWith(f.submitInput({ title: 'Blocked' }));
  const failed = f.submitTaskWith(f.submitInput({ title: 'Failed' }));
  const done = f.submitTaskWith(f.submitInput({ title: 'Done' }));
  for (const [task, status] of [[blocked, 'blocked'], [failed, 'failed'], [done, 'done']]) {
    f.db.prepare('UPDATE automation SET status=? WHERE task_id=?').run(status, task.task_id);
  }
  const { call } = await f.web();
  const health = await call('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.tasks, 4);
  assert.deepEqual(health.body.counts, { all: 4, active: 1, queued: 1, running: 0, blocked: 1, failed: 1, done: 1, open: 0 });
  assert.deepEqual(new Set(health.body.exceptions.map(task => task.id)), new Set([blocked.task_id, failed.task_id]));
  assert.equal((await call('/api/tasks?status=active')).body.tasks[0].id, queued.task_id);
});

test('model settings change new tasks while preserving credentials and pinned routes', async t => {
  const f = await fixture(t);
  const providers = { shared: { base_url: `${f.base}/v1`, api_key: roleKey, models: { fast: 'remote-fast' } } };
  f.configure({ extra: { providers, default: 'shared/fast' } });
  const configFile = join(f.home, 'config.json');
  const original = JSON.parse(readFileSync(configFile, 'utf8'));
  const { server, call } = await f.web();
  const settingsPath = '/api/settings/models';
  const put = (body, origin = server.url) => call(settingsPath, {
    method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const modelRole = (result, role = 'analysis') => result.body.roles.find(item => item.role === role);
  const initial = await call(settingsPath);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.roles.length, 5);
  assert.equal(modelRole(initial).base.model, 'mock-analysis');
  assert.equal(modelRole(initial).selection, null);
  assert.deepEqual(modelRole(initial, 'testing').base, { provider: 'shared', model: 'fast' });
  assert.deepEqual(initial.body.providers, [{ provider: 'shared', models: ['fast'] }]);
  assert.ok(!JSON.stringify(initial.body).includes(roleKey));
  assert.ok(!JSON.stringify(initial.body).includes(f.base));
  const update = { revision: initial.body.revision, roles: { analysis: { kind: 'direct', model: 'revised-model' } } };
  for (const origin of ['https://example.invalid', 'null', '']) {
    assert.equal((await put(update, origin)).status, 403);
  }
  assert.equal((await put({ ...update, roles: { router: { kind: 'direct', model: 'x' } } })).status, 400);
  assert.equal((await put({ ...update, roles: { testing: { kind: 'catalog', provider: 'shared', model: 'missing' } } })).status, 400);
  assert.equal((await put({ ...update, roles: { analysis: { kind: 'direct', model: roleKey } } })).status, 400);
  assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), original);

  const direct = await put(update);
  assert.equal(direct.status, 200);
  assert.equal(modelRole(direct).selection.model, 'revised-model');
  assert.equal((await put(update)).status, 409);
  assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), { ...original, role_models: update.roles });
  const { client } = await f.startMCP();
  const tool = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  };
  const pinned = await tool('start_workflow', {
    title: 'Pinned direct selection', goal: 'Verify that this task keeps its original route.',
    worktree: f.tree, idempotency_key: 'pinned-web-settings', stages: ['analysis']
  });
  const catalog = await put({ revision: direct.body.revision, roles: { analysis: { kind: 'catalog', provider: 'shared', model: 'fast' } } });
  assert.equal(catalog.status, 200);
  const automatic = f.submitTaskWith(f.submitInput());
  assert.equal(await f.run(), true);
  assert.equal((await call(`/api/tasks/${automatic.task_id}`)).body.task.status, 'done');
  assert.equal(f.model.requests.at(-1).model, 'remote-fast');

  const detail = await tool('resume_task', { task_id: pinned.task_id });
  await tool('delegate_model', { task_id: pinned.task_id, step_id: detail.todo[0].id,
    role: 'analysis', goal: 'Keep the original route.', question: 'Return the fixture response.' });
  assert.equal(f.model.requests.at(-1).model, 'revised-model');
  const reset = await put({ revision: catalog.body.revision, roles: { analysis: null } });
  assert.equal(reset.status, 200);
  assert.equal(modelRole(reset).selection, null);
  assert.equal(modelRole(reset).base.model, 'mock-analysis');
  assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), { ...original, role_models: {} });
});

test('Web providers reach their configured protocols through MCP delegation', async t => {
  const f = await fixture(t);
  const received = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
    const usage = { input_tokens: 2, output_tokens: 3, total_tokens: 5 };
    const payloads = {
      '/v1/chat/completions': { choices: [{ message: { content: 'chat result' } }] },
      '/custom-response': { output: [{ type: 'message', content: [{ type: 'output_text', text: 'responses result' }] }], usage },
      '/v1/messages': { content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'anthropic result' }], usage },
      '/v1beta/models/vendor-model:generateContent': {
        candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, { text: 'gemini result' }] } }],
        usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3, totalTokenCount: 5 }
      }
    };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(payloads[req.url]));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
  const { server, call } = await f.web();
  const route = '/api/settings/providers';
  const put = (path, body, origin = server.url) => call(path, { method: 'PUT',
    headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const initial = await call(route);
  assert.deepEqual(initial.body.providers, []);
  const { client } = await f.startMCP();
  const tool = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  };
  const key = 'fixture-upstream-key';
  const protocols = [
    ['openai_chat', '/v1', 'base', 'none', '/v1/chat/completions', 'chat result'],
    ['openai_responses', '/custom-response', 'full', 'auto', '/custom-response', 'responses result'],
    ['anthropic_messages', '/v1', 'base', 'auto', '/v1/messages', 'anthropic result'],
    ['gemini', '/v1beta', 'base', 'auto', '/v1beta/models/vendor-model:generateContent', 'gemini result']
  ];
  for (const [id, prefix, endpoint_mode, auth, requestPath, text] of protocols) {
    const before = await call(route);
    const provider = { label: `${id} fixture`, base_url: upstreamBase + prefix, protocol: id, endpoint_mode, auth,
      models: [{ alias: 'fast', id: 'vendor-model' }], ...(auth === 'none' ? {} : { api_key: key }) };
    const update = { revision: before.body.revision, id, provider };
    assert.equal((await put(route, update, 'https://example.invalid')).status, 403);
    const saved = await put(route, update);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.providers.find(entry => entry.id === id).has_api_key, auth !== 'none');
    assert.ok(!JSON.stringify(saved.body).includes(key));
    assert.equal((await put(route, update)).status, 409);
    const rolePath = '/api/settings/models';
    const configured = await put(rolePath, { revision: saved.body.revision,
      roles: { analysis: { kind: 'catalog', provider: id, model: 'fast' } } });
    assert.equal(configured.status, 200);
    const task = await tool('create_task', { title: `Verify ${id}`, goal: 'Verify provider protocol.', worktree: f.tree,
      first_step: { kind: 'model', description: 'Call the selected role model.' } });
    const result = await tool('delegate_model', { ...task, role: 'analysis', goal: 'Check selected model.', question: 'Respond.' });
    assert.equal(result.status, 'done', JSON.stringify(result));
    assert.equal(result.result, text);
    const request = received.at(-1);
    assert.equal(request.url, requestPath);
    if (id === 'openai_chat') {
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.body.model, 'vendor-model');
      assert.equal(request.body.messages[1].role, 'user');
    } else if (id === 'openai_responses') {
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      assert.equal(request.body.model, 'vendor-model');
      assert.equal(request.body.store, false);
      assert.equal(typeof request.body.instructions, 'string');
    } else if (id === 'anthropic_messages') {
      assert.equal(request.headers['x-api-key'], key);
      assert.equal(request.headers['anthropic-version'], '2023-06-01');
      assert.equal(request.body.model, 'vendor-model');
      assert.equal(request.body.messages.length, 1);
    } else {
      assert.equal(request.headers['x-goog-api-key'], key);
      assert.equal(request.body.contents[0].role, 'user');
      assert.ok(request.body.systemInstruction.parts[0].text);
    }
    const { api_key, ...edit } = provider;
    assert.equal((await put(route, { revision: configured.body.revision, id,
      provider: { ...edit, models: [{ alias: 'other', id: 'other-model' }] } })).body.error.code, 'model_in_use');
    const edited = await put(route, { revision: configured.body.revision, id, provider: { ...edit, label: 'Edited label',
      stream: true, first_token_timeout_ms: 120_000, idle_timeout_ms: 95_000, request_timeout_ms: 320_000 } });
    assert.equal(edited.status, 200);
    const savedProvider = edited.body.providers.find(entry => entry.id === id);
    assert.equal(savedProvider.has_api_key, auth !== 'none');
    assert.equal(savedProvider.stream, true);
    assert.equal(savedProvider.first_token_timeout_ms, 120_000);
    assert.equal(savedProvider.idle_timeout_ms, 95_000);
    assert.equal(savedProvider.request_timeout_ms, 320_000);
    assert.ok(!JSON.stringify(edited.body).includes(key));
  }
  assert.equal(received.length, 4);
});

test('provider model discovery and probes use draft settings without storing credentials or tasks', async t => {
  const f = await fixture(t);
  const requests = [];
  let failure = false;
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    requests.push({ url: req.url, method: req.method, headers: req.headers, body: raw ? JSON.parse(raw) : null });
    res.setHeader('content-type', 'application/json');
    if (failure) { res.writeHead(401); res.end(JSON.stringify({ error: { message: 'fixture-probe-secret' } })); return; }
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET') {
      if (url.pathname === '/gemini/models') res.end(JSON.stringify(url.searchParams.has('pageToken')
        ? { models: [{ name: 'models/second', displayName: 'Second', supportedGenerationMethods: ['generateContent'] }] }
        : { models: [{ name: 'models/model-one', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embed-only', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'next' }));
      else res.end(JSON.stringify(url.searchParams.has('after_id') ? { data: [{ id: 'second' }], has_more: false }
        : { data: [{ id: 'model-one' }, { id: 'model-one' }], ...(url.pathname === '/anthropic/models' ? { has_more: true, last_id: 'model-one' } : {}) }));
    } else if (url.pathname.endsWith('/messages')) res.end(JSON.stringify({ content: [{ type: 'text', text: 'OK' }] }));
    else if (url.pathname.endsWith('/responses')) res.end(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] }));
    else if (url.pathname.includes(':generateContent')) res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
    else res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => { upstream.closeAllConnections(); return new Promise(resolve => upstream.close(resolve)); });
  const base = `http://127.0.0.1:${upstream.address().port}`;
  f.configure();
  const original = readFileSync(join(f.home, 'config.json'), 'utf8');
  const { server, call } = await f.web();
  const post = (action, body, origin = server.url) => call(`/api/settings/providers/${action}`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const providers = await call('/api/settings/providers');
  const common = { revision: providers.body.revision, api_key: 'fixture-probe-secret', auth: 'auto', endpoint_mode: 'base' };
  for (const [protocol, prefix, header] of [
    ['openai_chat', '/chat', 'authorization'], ['openai_responses', '/responses', 'authorization'],
    ['anthropic_messages', '/anthropic', 'x-api-key'], ['gemini', '/gemini', 'x-goog-api-key']
  ]) {
    const input = { ...common, protocol, base_url: base + prefix };
    const discovered = await post('models', input);
    assert.equal(discovered.status, 200, JSON.stringify(discovered.body));
    assert.equal(discovered.body.models[0].id, 'model-one');
    assert.equal(discovered.body.models.length, ['gemini', 'anthropic_messages'].includes(protocol) ? 2 : 1);
    assert.equal(requests.at(-1).headers[header], header === 'authorization' ? 'Bearer fixture-probe-secret' : 'fixture-probe-secret');
    const tested = await post('test', { ...input, model: 'model-one' });
    assert.equal(tested.status, 200, JSON.stringify(tested.body));
    assert.equal(tested.body.reply, 'OK');
    assert.equal(tested.body.model, 'model-one');
    assert.ok(tested.body.elapsed_ms >= 0);
    const full = { ...input, endpoint_mode: 'full', base_url: base + requests.at(-1).url };
    assert.equal((await post('models', full)).status, 200);
  }
  const noAuth = { ...common, api_key: undefined, protocol: 'openai_chat', auth: 'none', base_url: base + '/chat' };
  assert.equal((await post('test', { ...noAuth, model: 'model-one' })).status, 200);
  assert.equal(requests.at(-1).headers.authorization, undefined);
  assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), original);
  assert.equal(f.db.prepare('SELECT count(*) AS total FROM tasks').get().total, 0);
  const count = requests.length;
  assert.equal((await post('test', { ...noAuth, model: 'model-one' }, 'https://example.invalid')).status, 403);
  assert.equal((await post('test', noAuth)).status, 400);
  assert.equal((await post('models', { ...noAuth, auth: 'auto' })).status, 400);
  assert.equal(requests.length, count);
  failure = true;
  const rejected = await post('test', { ...noAuth, model: 'model-one' });
  assert.equal(rejected.status, 502);
  assert.match(rejected.body.error.message, /HTTP 401/);
  assert.equal(JSON.stringify(rejected.body).includes('fixture-probe-secret'), false);
  failure = false;
  const provider = { label: 'Saved supplier', base_url: base + '/chat', protocol: 'openai_chat', auth: 'auto', endpoint_mode: 'base',
    api_key: common.api_key, models: [{ alias: 'fast', id: 'model-one' }] };
  const saved = await call('/api/settings/providers', { method: 'PUT', headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ revision: common.revision, id: 'saved', provider }) });
  assert.equal(saved.status, 200);
  const input = { ...common, api_key: undefined, saved_id: 'saved', base_url: provider.base_url, protocol: 'openai_chat', revision: saved.body.revision };
  assert.equal((await post('test', { ...input, model: 'model-one' })).status, 200);
  assert.equal(requests.at(-1).headers.authorization, 'Bearer fixture-probe-secret');
  const finalCount = requests.length;
  assert.equal((await post('models', { ...input, base_url: base + '/changed' })).status, 400);
  assert.equal((await post('models', { ...input, revision: common.revision })).status, 409);
  assert.equal(requests.length, finalCount);
});

test('a version 4 database migrates to version 9 and backfills task creation time and root', async t => {
  const root = mkdtempSync(join(tmpdir(), 'orchestrator-migrate-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const home = join(root, 'home'); mkdirSync(home);
  const db = openStore(home);
  const taskId = '11111111-1111-4111-8111-111111111111';
  const stepId = '22222222-2222-4222-8222-222222222222';
  const started = 1700000000000;
  db.prepare(`INSERT INTO tasks(id,title,goal,snapshot,create_key,input_hash,closed)
    VALUES(?,?,?,?,?,?,0)`).run(taskId, 'Legacy task', 'Legacy goal', '{}', 'legacy', 'hash');
  db.prepare(`INSERT INTO steps(id,task_id,seq,kind,description,status)
    VALUES(?,?,1,'model','Legacy step','done')`).run(stepId, taskId);
  db.prepare(`INSERT INTO calls(id,task_id,step_id,input_hash,role,endpoint,model,summary,original_input,status,owner,attempt_no,started)
    VALUES(?,?,?,?,'analysis','legacy','legacy-model','goal','{}','done',1,1,?)`)
    .run('33333333-3333-4333-8333-333333333333', taskId, stepId, 'hash', started);
    db.exec(`DROP TABLE task_submission_aliases; DROP INDEX tasks_parent; DROP INDEX tasks_root; DROP INDEX automation_retry_queue;
    ALTER TABLE tasks DROP COLUMN parent_task_id; ALTER TABLE tasks DROP COLUMN root_task_id;
    ALTER TABLE tasks DROP COLUMN parent_step_id; ALTER TABLE tasks DROP COLUMN relation;
    ALTER TABLE tasks DROP COLUMN orchestration_id; ALTER TABLE tasks DROP COLUMN result;
    ALTER TABLE automation DROP COLUMN retry_count;
    ALTER TABLE automation DROP COLUMN max_retries; ALTER TABLE automation DROP COLUMN next_retry_at;
    ALTER TABLE automation DROP COLUMN retry_policy;
    ALTER TABLE calls DROP COLUMN progress_state; ALTER TABLE calls DROP COLUMN last_progress_at;
    ALTER TABLE tasks DROP COLUMN created; PRAGMA user_version=4;`);
  db.close();
  const reopened = openStore(home);
  try {
    const version = reopened.prepare('PRAGMA user_version').get().user_version;
    assert.equal(version, 9);
    const row = reopened.prepare('SELECT created,title,root_task_id FROM tasks WHERE id=?').get(taskId);
    assert.equal(row.created, started);
    assert.equal(row.title, 'Legacy task');
    assert.equal(row.root_task_id, taskId);
    assert.equal(reopened.prepare('SELECT count(*) AS total FROM calls').get().total, 1);
  } finally {
    reopened.close();
  }
});

test('monitor lists child blockers, supports attempt>=2 retryable flags, and deletes unused providers', async t => {
  const f = await fixture(t);
  const providers = {
    removable: { base_url: `${f.base}/v1`, api_key: roleKey, models: { fast: 'fixture-fast' } },
    active: { base_url: `${f.base}/v1`, api_key: roleKey, models: { fast: 'fixture-fast' } }
  };
  f.configure({ extra: { providers, default: 'active/fast' } });
  const { server, call } = await f.web();

  // Delete provider validation (in-use rejected, unused deleted).
  const initialProviders = await call('/api/settings/providers');
  assert.equal(initialProviders.body.providers.length, 2);
  const del = (id, revision) => call(`/api/settings/providers/${id}`, {
    method: 'DELETE',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ revision })
  });
  assert.equal((await del('active', initialProviders.body.revision)).status, 400);
  const deleted = await del('removable', initialProviders.body.revision);
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body.providers.map(p => p.id), ['active']);

  // Multi-attempt unknown call keeps retryable=true until retried; failed child surfaces blocker in listTasks.
  const parent = f.submitTaskWith(f.submitInput({ title: 'Parent task', idempotency_key: 'parent-web' }));
  await f.run({ analysis: 0.9 });
  const parent2 = f.submitTaskWith(f.submitInput({ title: 'Parent with child', idempotency_key: 'parent-web-2' }));
  const routerStep = parent2 && (await call(`/api/tasks/${parent2.task_id}`)).body.lifecycle[0].step_id;
  const child = f.submitTaskWith(f.submitInput({
    title: 'Child failing task', idempotency_key: 'child-web-2',
    parent_task_id: parent2.task_id, parent_step_id: routerStep, relation: 'analysis_child'
  }));
  f.model.mode = 'error';
  await f.run({ analysis: 0.9 });
  const childDetail = (await call(`/api/tasks/${child.task_id}`)).body;
  const call1 = childDetail.blocker.call_id;
  await call(`/api/tasks/${child.task_id}/actions`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'retry_call', call_id: call1, user_authorization: `RETRY ${call1}` })
  });
  await f.run({ analysis: 0.9 });
  const secondUnknown = (await call(`/api/tasks/${child.task_id}`)).body;
  assert.equal(secondUnknown.calls.find(c => c.call_id === call1).retryable, false);
  assert.equal(secondUnknown.calls.find(c => c.attempt_no === 2).retryable, true);

  const list = (await call('/api/tasks?roots=1')).body;
  const parentSummary = list.tasks.find(item => item.task_id === parent2.task_id);
  assert.equal(parentSummary.children_count, 1);
  assert.equal(parentSummary.status, 'blocked');
  assert.equal(parentSummary.blocker.code, 'child_blocked');
  assert.ok(parent);
});

test('failed tasks mark claimed steps as failed and retain last model in list', async t => {
  const f = await fixture(t);
  f.configure({ models: ['analysis'] });
  f.model.mode = 'invalid-json';
  const task = f.submitTaskWith(f.submitInput({ title: 'Failed analysis view', idempotency_key: 'failed-analysis-view' }));
  await f.run({ analysis: 0.9 });
  const { call } = await f.web();
  const detail = (await call(`/api/tasks/${task.task_id}`)).body;
  assert.equal(detail.task.status, 'failed');
  assert.equal(detail.task.provider, 'analysis');
  assert.equal(detail.task.model, 'mock-analysis');
  assert.equal(detail.lifecycle.find(node => node.phase === 'analysis').status, 'failed');
  const list = (await call('/api/tasks?status=failed')).body;
  const summary = list.tasks.find(item => item.task_id === task.task_id);
  assert.equal(summary.provider, 'analysis');
  assert.equal(summary.model, 'mock-analysis');
});

test('web can start and stop a managed worker and surfaces live model and claim activity', async t => {
  const f = await fixture(t);
  f.configure({ models: ['analysis', 'review'] });
  const { server, call } = await f.web();
  const postWorker = (action, origin = server.url) => call(`/api/worker/${action}`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}'
  });

  // Origin & method guardrails
  assert.equal((await postWorker('start', 'https://example.invalid')).status, 403);
  assert.equal((await call('/api/worker/start')).status, 405);

  const initial = await call('/api/worker');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.online, 0);
  assert.equal(initial.body.managed.running, false);
  assert.equal(initial.body.role_models.find(item => item.role === 'analysis').model, 'mock-analysis');
  assert.equal(initial.body.role_models.find(item => item.role === 'router').model, 'jev-1.14');

  // Start Web-managed worker
  const started = await postWorker('start');
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.action, 'started');
  assert.equal(started.body.worker.online, 1);
  assert.equal(started.body.worker.managed.running, true);
  assert.equal(started.body.worker.instances[0].managed, true);
  assert.equal(started.body.worker.instances[0].activity_state, 'idle');

  // Already running returns idempotent status without spawning a second instance
  const again = await postWorker('start');
  assert.equal(again.status, 200);
  assert.equal(again.body.action, 'already_running');
  assert.equal(again.body.worker.online, 1);

  // Simulate a live claimed task owned by the managed worker PID and verify model & feed visibility
  const pid = started.body.worker.instances[0].pid;
  const task = f.submitTaskWith(f.submitInput({ title: 'Live worker visibility task', idempotency_key: 'live-worker-vis' }));
  f.db.prepare("UPDATE automation SET status='running', owner=?, claimed_at=? WHERE task_id=?")
    .run(pid, Date.now(), task.task_id);
  const liveOverview = await call('/api/health');
  assert.equal(liveOverview.status, 200);
  assert.equal(liveOverview.body.worker.instances[0].activity_state, 'routing');
  assert.equal(liveOverview.body.worker.instances[0].current.task_id, task.task_id);
  assert.equal(liveOverview.body.worker.instances[0].current.model, 'jev-1.14');
  assert.equal(liveOverview.body.worker.feed.some(item => item.kind === 'worker_started' && item.pid === pid), true);
  assert.equal(liveOverview.body.worker.feed.some(item => item.kind === 'task_claimed' && item.task_id === task.task_id), true);
  assert.equal(JSON.stringify(liveOverview.body).includes(roleKey), false);
  assert.equal(JSON.stringify(liveOverview.body).includes(routerAuth), false);
  f.db.prepare("UPDATE automation SET status='done', owner=NULL, claimed_at=NULL WHERE task_id=?").run(task.task_id);

  // Stop Web-managed worker cleanly (graceful IPC marks stopped_at)
  const stopped = await postWorker('stop');
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  assert.equal(stopped.body.action, 'stopped');
  assert.equal(stopped.body.worker.online, 0);
  assert.equal(stopped.body.worker.managed.running, false);
  assert.equal(stopped.body.worker.state, 'offline');
  assert.equal(stopped.body.worker.feed.some(item => item.kind === 'worker_stopped' && item.pid === pid), true);
});
