import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
    if (model.mode === 'error') { res.writeHead(503); return res.end('temporarily unavailable'); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      choices: [{ message: { content: 'Mock result for the fixture.' } }],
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
  const web = async () => {
    const server = await startWebServer(db, home, { port: 0 });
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

test('a version 4 database migrates to version 5 and backfills task creation time', async t => {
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
  db.exec('PRAGMA user_version=4; ALTER TABLE tasks DROP COLUMN created;');
  db.close();
  const reopened = openStore(home);
  try {
    const version = reopened.prepare('PRAGMA user_version').get().user_version;
    assert.equal(version, 5);
    const row = reopened.prepare('SELECT created,title FROM tasks WHERE id=?').get(taskId);
    assert.equal(row.created, started);
    assert.equal(row.title, 'Legacy task');
    assert.equal(reopened.prepare('SELECT count(*) AS total FROM calls').get().total, 1);
  } finally {
    reopened.close();
  }
});
