import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Agent, ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { openStore } from '../dist/database.js';
import { startWebServer } from '../dist/web/server.js';

const run = promisify(execFile);
const bin = (entry) => fileURLToPath(new URL(`../dist/${entry}.js`, import.meta.url));
const routerPath = '/api/settings/router';
const providersPath = '/api/settings/providers';
const routerEndpoint = 'https://opencode.ai/inference/go/systemone/v1/systemone';
const routerEnv = 'AI_ORCHESTRATOR_SHARED_TEST_JEV_KEY';
const localKey = 'local-fixture-router-credential';
const environmentKey = 'environment-fixture-router-credential';
const roleKey = 'local-fixture-role-credential';
const model = 'mock-analysis';

function repoFixture(root, name) {
  const tree = join(root, name);
  mkdirSync(tree);
  const git = (...args) => execFileSync('git', ['-C', tree, ...args], { stdio: 'pipe' });
  git('init', '-b', 'main');
  git('-c', 'user.name=Example', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-m', 'fixture');
  return tree;
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function close(server) {
  return new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

async function rejectingProxy(t) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, target: req.url });
    res.writeHead(502).end();
  });
  server.on('connect', (req, socket) => {
    requests.push({ method: req.method, target: req.url });
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  const url = await listen(server);
  t.after(() => close(server));
  return { url, requests };
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'orchestrator-shared-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const requests = [], clients = [];
  const upstream = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ method: req.method, path: req.url, auth: req.headers.authorization, body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/decision') {
      if (req.headers.authorization !== `Bearer ${localKey}`) return res.writeHead(401).end('{}');
      const answers = Object.fromEntries(Object.keys(body.questions).map(role =>
        [role, { type: 'noul', noul: role === 'analysis' ? 0.9 : 0.1 }]));
      return res.end(JSON.stringify({ answers }));
    }
    if (req.headers.authorization !== `Bearer ${roleKey}`) return res.writeHead(401).end('{}');
    if (req.method === 'GET' && req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: model }] }));
    if (req.method === 'POST' && req.url === '/v1/chat/completions')
      return res.end(JSON.stringify({ choices: [{ message: { content: raw.includes('Perform the requested analysis') ? JSON.stringify({ outcome: 'analysis_complete', conclusion: 'Fixture analysis.', evidence_refs: [], hypotheses: [], open_questions: [] }) : 'OK' } }] }));
    return res.writeHead(404).end('{}');
  });
  const origin = await listen(upstream);
  const baseURL = `${origin}/v1`;
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    router: { provider: 'opencode-go', model: 'jev-1.14', key_env: routerEnv },
    roles: { analysis: { base_url: baseURL, api_key: roleKey, model } }
  }));
  const db = openStore(home);
  const web = await startWebServer(db, home, { port: 0 });
  const webClient = new Agent();
  t.after(async () => {
    await Promise.allSettled(clients.map(client => client.close()));
    await webClient.destroy();
    await Promise.all([web.close(), close(upstream)]);
    db.close();
    assert.equal(join(tmpdir(), root.split(/[\\/]/).at(-1)), root);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !/^(?:AI_ORCHESTRATOR_|OPENCODE_GO_API_KEY$|NODE_OPTIONS$|NODE_USE_ENV_PROXY$|(?:HTTPS?|ALL|NO)_PROXY$)/i.test(name))),
    AI_ORCHESTRATOR_HOME: home
  };
  async function http(path, init = {}) {
    const response = await fetch(web.url + path, { ...init, dispatcher: webClient, signal: AbortSignal.timeout(5000) });
    return { status: response.status, body: await response.json() };
  }
  function putRouter(body, headers = { origin: web.url, 'content-type': 'application/json' }) {
    return http(routerPath, { method: 'PUT', headers, body: JSON.stringify(body) });
  }
  async function connect(tree, preload) {
    const client = new Client({ name: 'fixture-project', version: '1' });
    clients.push(client);
    const options = preload ? ['--import', preload] : [];
    const transport = new StdioClientTransport({ command: process.execPath, args: [...options, bin('server')], cwd: tree, env });
    await client.connect(transport);
    return {
      pid: transport.pid,
      async call(name, args) {
        const result = await client.callTool({ name, arguments: args });
        assert.equal(result.isError, undefined, JSON.stringify(result.content));
        return JSON.parse(result.content[0].text);
      }
    };
  }
  function preload(name, source) {
    const path = join(root, `${name}.mjs`);
    writeFileSync(path, source);
    return pathToFileURL(path).href;
  }
  function worker() {
    // Keep the production dispatcher intact so even an accidental direct request stays on loopback.
    const script = preload('worker-loopback', `
      const originalFetch = globalThis.fetch;
      const upstream = ${JSON.stringify(origin)};
      globalThis.fetch = (url, init) => {
        const target = String(url) === ${JSON.stringify(routerEndpoint)} ? upstream + '/decision' : String(url);
        if (new URL(target).origin !== upstream) throw new Error('Unexpected network origin in worker fixture.');
        return originalFetch(target, init);
      };
    `);
    return run(process.execPath, ['--import', script, bin('worker'), '--once'], { env, timeout: 15000 });
  }
  return { web, requests, http, putRouter, connect, preload, worker, baseURL, origin, tree: name => repoFixture(root, name) };
}

function assertRouter(result, source, proxyURL) {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.match(result.body.revision, /^[a-f0-9]{64}$/);
  assert.equal(result.body.key_source, source);
  assert.equal(result.body.has_api_key, source !== 'missing');
  assert.equal(result.body.proxy_url, proxyURL);
  assert.equal(Object.hasOwn(result.body, 'api_key'), false);
  assert.ok(!JSON.stringify(result.body).includes(localKey));
  assert.ok(!JSON.stringify(result.body).includes(environmentKey));
  return result.body.revision;
}

function submit(project, tree, name) {
  return project.call('submit_task', {
    title: `Review ${name}`, goal: 'Analyze the fixture project.', worktree: tree,
    mode: 'read_only', acceptance_criteria: ['Report one finding.'], idempotency_key: name
  });
}

test('router settings enforce same-origin JSON, report key source, and never return the credential', async t => {
  const previous = process.env[routerEnv];
  delete process.env[routerEnv];
  t.after(() => {
    if (previous === undefined) delete process.env[routerEnv];
    else process.env[routerEnv] = previous;
  });
  const f = await fixture(t);
  const proxy = await rejectingProxy(t);
  const revision = assertRouter(await f.http(routerPath), 'missing', '');
  const update = { revision, api_key: localKey, proxy_url: proxy.url };
  const foreign = await f.putRouter(update, { origin: f.origin, 'content-type': 'application/json' });
  assert.equal(foreign.status, 403);
  const wrongType = await f.putRouter(update, { origin: f.web.url, 'content-type': 'text/plain' });
  assert.equal(wrongType.status, 415);
  assert.equal(assertRouter(await f.http(routerPath), 'missing', ''), revision);

  process.env[routerEnv] = environmentKey;
  const envRevision = assertRouter(await f.http(routerPath), 'environment', '');
  const saved = assertRouter(await f.putRouter({ ...update, revision: envRevision }), 'local', proxy.url);
  assert.notEqual(saved, envRevision);
  assert.equal(assertRouter(await f.http(routerPath), 'local', proxy.url), saved);
  const stale = await f.putRouter({ revision: envRevision, clear_api_key: true });
  assert.equal(stale.status, 409);

  const disabled = assertRouter(await f.putRouter({ revision: saved, proxy_url: '' }), 'local', '');
  assert.notEqual(disabled, saved);
  const cleared = assertRouter(await f.putRouter({ revision: disabled, clear_api_key: true }), 'environment', '');
  assert.notEqual(cleared, disabled);
  delete process.env[routerEnv];
  assertRouter(await f.http(routerPath), 'missing', '');
  assert.deepEqual(proxy.requests, []);
});

test('one Web router configuration runs automatic tasks from two independent project MCPs without an environment key', async t => {
  const f = await fixture(t);
  const trees = [f.tree('first-project'), f.tree('second-project')];
  const first = await f.connect(trees[0]);
  const second = await f.connect(trees[1]);
  assert.notEqual(first.pid, second.pid);
  const revision = assertRouter(await f.http(routerPath), 'missing', '');
  assertRouter(await f.putRouter({ revision, api_key: localKey }), 'local', '');

  const clients = [first, second];
  const submissions = await Promise.all(clients.map((client, index) => submit(client, trees[index], `project-${index}`)));
  assert.notEqual(submissions[0].task_id, submissions[1].task_id);
  for (const submission of submissions) assert.equal(submission.status, 'queued', JSON.stringify(submission));
  await f.worker();
  await f.worker();
  for (const [index, client] of clients.entries()) {
    const state = await client.call('resume_task', { task_id: submissions[index].task_id });
    assert.equal(state.automatic.status, 'done', JSON.stringify(state.automatic));
    assert.equal(state.automatic.call_counts.router, 1);
    assert.equal(state.automatic.call_counts.analysis, 1);
  }
  assert.deepEqual(f.requests.map(request => [request.path, request.auth]), [
    ['/decision', `Bearer ${localKey}`], ['/v1/chat/completions', `Bearer ${roleKey}`],
    ['/decision', `Bearer ${localKey}`], ['/v1/chat/completions', `Bearer ${roleKey}`]
  ]);
});

test('the Worker dispatches the router request via the configured HTTP CONNECT proxy', async t => {
  const f = await fixture(t);
  const proxy = await rejectingProxy(t);
  const tree = f.tree('proxy-project');
  const project = await f.connect(tree);
  const revision = assertRouter(await f.http(routerPath), 'missing', '');
  const saved = assertRouter(await f.putRouter({ revision, api_key: localKey, proxy_url: proxy.url }), 'local', proxy.url);
  const task = await submit(project, tree, 'proxied');
  assert.equal(task.status, 'queued', JSON.stringify(task));
  await f.worker();

  assert.deepEqual(proxy.requests, [{ method: 'CONNECT', target: new URL(f.origin).host }]);
  assert.deepEqual(f.requests, []);
  const state = await project.call('resume_task', { task_id: task.task_id });
  assert.equal(state.automatic.status, 'blocked');
  assert.equal(state.automatic.blocker.code, 'unknown_call');
  assert.equal(state.automatic.call_counts.router, 1);
  assert.equal(state.automatic.call_counts.analysis, 0);

  assertRouter(await f.putRouter({ revision: saved, proxy_url: '' }), 'local', '');
  const direct = await submit(project, tree, 'direct');
  assert.equal(direct.status, 'queued', JSON.stringify(direct));
  await f.worker();
  const directState = await project.call('resume_task', { task_id: direct.task_id });
  assert.equal(directState.automatic.status, 'done', JSON.stringify(directState.automatic));
  assert.equal(proxy.requests.length, 1);
  assert.deepEqual(f.requests.map(request => request.path), ['/decision', '/v1/chat/completions']);
});

test('MCP role calls and Web provider probes stay direct with a process-wide proxy dispatcher', async t => {
  const f = await fixture(t);
  const globalProxy = await rejectingProxy(t);
  const dispatcher = new ProxyAgent(globalProxy.url);
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(dispatcher);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await dispatcher.destroy();
  });
  await assert.rejects(fetch(`${f.origin}/canary`, { signal: AbortSignal.timeout(5000) }));
  assert.deepEqual(globalProxy.requests, [{ method: 'CONNECT', target: new URL(f.origin).host }]);
  globalProxy.requests.length = 0;

  const tree = f.tree('direct-role-project');
  const project = await f.connect(tree, f.preload('global-proxy', `
    import { ProxyAgent, setGlobalDispatcher } from ${JSON.stringify(import.meta.resolve('undici'))};
    setGlobalDispatcher(new ProxyAgent(${JSON.stringify(globalProxy.url)}));
  `));
  const task = await project.call('start_workflow', {
    title: 'Direct role request', goal: 'Analyze the fixture.', worktree: tree,
    idempotency_key: 'direct-role', stages: ['analysis']
  });
  const role = await project.call('delegate_model', {
    task_id: task.task_id, step_id: task.step_id, role: 'analysis', goal: 'Analyze the fixture.', question: 'Is the fixture reachable?'
  });
  assert.equal(role.status, 'done', JSON.stringify(role));

  const providers = await f.http(providersPath);
  assert.equal(providers.status, 200, JSON.stringify(providers.body));
  const headers = { origin: f.web.url, 'content-type': 'application/json' };
  const draft = { revision: providers.body.revision, api_key: roleKey, base_url: f.baseURL, protocol: 'openai_chat' };
  const discovered = await f.http(`${providersPath}/models`, { method: 'POST', headers, body: JSON.stringify(draft) });
  assert.equal(discovered.status, 200, JSON.stringify(discovered.body));
  assert.equal(discovered.body.models[0].id, model);
  const checked = await f.http(`${providersPath}/test`, { method: 'POST', headers, body: JSON.stringify({ ...draft, model }) });
  assert.equal(checked.status, 200, JSON.stringify(checked.body));
  assert.equal(checked.body.reply, 'OK');
  assert.deepEqual(f.requests.map(request => [request.method, request.path]), [
    ['POST', '/v1/chat/completions'], ['GET', '/v1/models'], ['POST', '/v1/chat/completions']
  ]);
  assert.deepEqual(globalProxy.requests, []);
});
