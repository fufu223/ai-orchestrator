import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const serverFile = fileURLToPath(new URL('../dist/server.js', import.meta.url));
const secret = ['sk', 'fictionalTestCredential123456'].join('-');
const review = { role: 'review', goal: 'Review observations', question: 'What should be checked next?' };
const note = { action: 'complete_local', idempotency_key: 'observed-1', category: 'verified', summary: 'Compared output bytes',
  evidence: ['Equal digests'], next_step: { kind: 'model', description: 'Review facts' } };

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ai-orchestrator-test-'));
  const tree = join(root, 'repo'), home = join(root, 'local');
  mkdirSync(tree); mkdirSync(home);
  const git = (...args) => execFileSync('git', ['-C', tree, ...args], { stdio: 'pipe' });
  git('init', '-b', 'main');
  git('-c', 'user.name=Example', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture');
  const clients = [], requests = [], logs = [], auth = [], paths = [];
  const model = { mode: 'ok', received: null, release: null };
  const http = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    paths.push(req.url);
    auth.push([req.headers.authorization, req.headers['x-api-key']]);
    if (model.mode === 'hold') await new Promise(resolve => { model.release = resolve; model.received?.(); });
    if (model.mode === 'disconnect') return res.destroy();
    if (model.mode === 'error') { res.writeHead(503); return res.end(secret); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: model.mode === 'unsafe' ? secret : model.reply ?? 'Check the publication timestamp.' } }],
      usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 } }));
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  const profile = { alias: 'fixture', model: 'mock-review', key_env: 'FIXTURE_MODEL_KEY', base_url: `http://127.0.0.1:${http.address().port}/v1` };
  const configure = (changes = {}) => writeFileSync(join(home, 'config.json'), JSON.stringify({ roles: { review: { ...profile, ...changes } } }));
  configure();
  t.after(async () => {
    model.release?.();
    await Promise.allSettled(clients.map(c => c.close()));
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  async function connect() {
    const transport = new StdioClientTransport({ command: process.execPath, args: [serverFile], stderr: 'pipe',
      env: { AI_ORCHESTRATOR_HOME: home, FIXTURE_MODEL_KEY: 'fixture-auth-only', PATH: process.env.PATH } });
    transport.stderr.on('data', b => logs.push(b.toString()));
    const client = new Client({ name: 'acceptance', version: '1' });
    await client.connect(transport); clients.push(client);
    return { client, transport, async call(name, args, expectedCode) {
      const r = await client.callTool({ name, arguments: args });
      const v = JSON.parse(r.content[0].text);
      if (expectedCode) { assert.equal(r.isError, true); assert.equal(v.code, expectedCode); }
      else assert.ok(!r.isError, JSON.stringify(v));
      return v;
    } };
  }
  function create(kind = 'model') { return { title: 'Example task', goal: 'Check published content', worktree: tree,
    first_step: { kind, description: 'Read-only verification' } }; }
  function clean(credential = secret) {
    for (const file of readdirSync(home).filter(f => f.startsWith('tasks.sqlite')))
      assert.equal(readFileSync(join(home, file)).includes(Buffer.from(credential)), false, file);
    assert.equal(logs.join('').includes(credential), false);
  }
  return { connect, create, home, tree, model, requests, auth, paths, configure, clean, baseURL: profile.base_url };
}

test('direct role settings work in MCP without environment credentials or a project role file', async t => {
  const f = await fixture(t);
  const model = 'fixture-model', key = 'a-local-fixture-credential';
  writeFileSync(join(f.home,'config.json'), JSON.stringify({ roles: { testing: {
    base_url: f.baseURL, api_key: key, model, reasoning_effort: 'high'
  } } }));
  const session = await f.connect();
  assert.deepEqual((await session.client.listResources()).resources.map(r => r.uri), ['orchestrator://models']);
  const resource = await session.client.readResource({ uri: 'orchestrator://models' });
  assert.deepEqual(JSON.parse(resource.contents[0].text), { roles: { testing: `testing/${model}` } });
  await session.call('create_task', { ...f.create(), title: key }, 'sensitive_data');
  const ids = await session.call('start_workflow',{title:'Local model',goal:'Check local route',worktree:f.tree,idempotency_key:'local',stages:['testing']});
  const call = await session.call('delegate_model',{...ids,role:'testing',goal:'Check local route',question:'Give one test case.'});
  assert.equal(call.status,'done');
  assert.equal(call.endpoint,'testing');
  assert.deepEqual(f.paths,['/v1/chat/completions']);
  assert.deepEqual(f.auth,[[`Bearer ${key}`,undefined]]);
  assert.equal(f.requests[0].reasoning_effort,'high');
  assert.equal(f.requests[0].model,model);
  f.model.reply = key;
  const echo = await session.call('create_task', f.create());
  const rejected = await session.call('delegate_model', { ...echo, ...review, role: 'testing' });
  assert.equal(rejected.status, 'unknown');
  assert.equal(rejected.diagnostic.code, 'sensitive_data');
  assert.ok(!JSON.stringify(rejected).includes(key));
  f.clean(key);
});

test('project workflow pins each route, recovers failed tests and hands off through documentation', async t => {
  const a = await fixture(t), b = await fixture(t);
  const model = 'shared';
  const providers = { first: { base_url:a.baseURL, api_key:'fixture-a', models:[model] },
    second: { base_url:b.baseURL, api_key:'fixture-b', models:[model] } };
  const roles = { analysis:'first/shared', development:'first/shared', testing:'second/shared', documentation:'first/shared' };
  const file = join(a.home,'config.json');
  writeFileSync(file, JSON.stringify({ providers, roles }));
  let session = await a.connect();
  const input = {title:'Project roles',goal:'Run a full workflow',worktree:a.tree,idempotency_key:'wf',stages:Object.keys(roles),
    overrides:{documentation:{source:'local',provider:'second',model}}};
  const start = await session.call('start_workflow',input);
  const task = {task_id:start.task_id};
  const state = () => session.call('resume_task', task);
  writeFileSync(file,JSON.stringify({providers,roles:{analysis:'second/shared'}}));
  assert.deepEqual(await session.call('start_workflow',input),start);
  async function step(phase,exitCode) {
    const current = (await state()).todo[0]; assert.equal(current.phase,phase);
    const ids = {...task,step_id:current.id};
    if (current.kind === 'model') {
      const result=await session.call('delegate_model',{...ids,role:phase,goal:input.goal,question:'Give the next deliverable.'});
      assert.equal(result.status,'done'); assert.equal(result.endpoint,current.assignment.provider);
    } else {
      const event={...ids,idempotency_key:current.id,action:'complete_local',category:'verified',summary:'Local check',
        ...(exitCode === undefined ? {} : {execution:{command:'node --test',exit_code:exitCode,summary:exitCode?'Assertion failed':'All passed'}})};
      const saved=await session.call('record_progress',event);
      assert.deepEqual(await session.call('record_progress',event),saved);
    }
  }
  await step('analysis'); await step('development'); await step('apply_patch'); await step('testing');
  const gate=(await state()).todo[0];
  await session.call('record_progress',{...task,step_id:gate.id,idempotency_key:'skip',action:'complete_local',category:'verified',summary:'Claimed success'},'execution_required');
  await step('run_tests',1); await session.client.close(); session=await a.connect();
  assert.equal((await state()).events.at(-1).execution.exit_code,1);
  await step('development'); await step('apply_patch'); await step('run_tests',0); await step('documentation'); await step('write_docs');
  const final=await state(); assert.equal(final.closed,true); assert.equal(final.todo.length,0);
  assert.deepEqual(a.auth,Array(3).fill(['Bearer fixture-a',undefined]));
  assert.deepEqual(b.auth,Array(2).fill(['Bearer fixture-b',undefined]));
  assert.ok(!JSON.stringify(final).includes('fixture-a') && !JSON.stringify(final).includes('fixture-b'));
});

test('lost write acknowledgements: same IDs after restart, conflict on changed input, facts and drift retained', async t => {
  const f = await fixture(t);
  const a = await f.connect();
  assert.deepEqual((await a.client.listTools()).tools.map(x => x.name).sort(), ['continue_task','create_task','delegate_model','find_tasks','record_progress','resolve_task','resume_task','start_workflow','submit_task']);
  const create = { ...f.create('local'), idempotency_key: 'stable' };
  const first = await a.call('create_task', create);
  const event = await a.call('record_progress', { ...first, ...note });
  await a.client.close();
  const b = await f.connect();
  assert.deepEqual(await b.call('create_task', create), first);
  await b.call('create_task', { ...create, title: 'Changed' }, 'key_conflict');
  assert.deepEqual(await b.call('record_progress', { ...first, ...note }), event);
  await b.call('record_progress', { ...first, ...note, summary: 'Different' }, 'key_conflict');
  writeFileSync(join(f.tree, 'drift.txt'), 'change');
  const resumed = await b.call('resume_task', { task_id: first.task_id });
  assert.equal(resumed.worktree_state, 'changed');
  assert.equal(resumed.events.length, 1); assert.equal(resumed.steps.length, 2);
  assert.equal(resumed.todo[0].id, event.next_step_id); assert.equal(resumed.verified_facts[0].summary, note.summary);
  const second = await b.call('create_task', f.create('local'));
  const other = await b.call('resume_task', { task_id: second.task_id });
  assert.equal(other.steps[0].label, resumed.steps[0].label); assert.notEqual(second.step_id, first.step_id);
  await b.call('record_progress', { ...first, ...note, step_id: event.next_step_id, idempotency_key: 'fake-completion' }, 'invalid_transition');
  await b.call('delegate_model', { ...second, step_id: event.next_step_id, ...review }, 'invalid_step');
});

test('two independent MCP processes share one paid request and the saved result', async t => {
  const f = await fixture(t);
  const [a,b] = await Promise.all([f.connect(), f.connect()]);
  assert.notEqual(a.transport.pid, b.transport.pid);
  const ids = await a.call('create_task', f.create());
  f.model.mode = 'hold';
  const received = new Promise(resolve => { f.model.received = resolve; });
  const first = a.call('delegate_model', { ...ids, ...review });
  await received;
  const competing = await b.call('delegate_model', { ...ids, ...review });
  assert.equal(competing.status, 'running');
  f.model.release();
  const completed = await first;
  assert.equal(completed.call_id, competing.call_id); assert.equal(completed.status, 'done');
  assert.deepEqual(await b.call('delegate_model', { ...ids, ...review }), completed);
  await b.call('delegate_model', { ...ids, ...review, goal: 'Changed goal' }, 'step_conflict');
  await a.client.close(); await b.client.close();
  const c = await f.connect();
  const resumed = await c.call('resume_task', { task_id: ids.task_id });
  assert.deepEqual(resumed.model_opinions, [completed]); assert.equal(resumed.todo.length, 0);
  assert.equal(completed.usage.total_tokens, 16); assert.equal(f.requests.length, 1);
});

test('disconnect: one request after resume, two after a concurrent authorized retry and its replay', async t => {
  const f = await fixture(t);
  const [a,b] = await Promise.all([f.connect(), f.connect()]);
  const ids = await a.call('create_task', f.create());
  const input = { ...ids, ...review };
  f.model.mode = 'disconnect';
  const lost = await a.call('delegate_model', input);
  assert.equal(lost.status, 'unknown'); assert.match(lost.notice, /billed/);
  await a.client.close();
  const c = await f.connect();
  assert.equal((await c.call('resume_task', { task_id: ids.task_id })).unknown_calls[0].call_id, lost.call_id);
  assert.equal((await c.call('delegate_model', input)).status, 'unknown');
  const retry = { ...input, retry_of_call_id: lost.call_id, user_authorization: `RETRY ${lost.call_id}` };
  await b.call('delegate_model', { ...retry, user_authorization: 'yes' }, 'authorization_required');
  await b.call('delegate_model', { ...retry, facts: ['Different input'] }, 'invalid_retry');
  assert.equal(f.requests.length, 1);
  f.model.mode = 'ok';
  const [left, right] = await Promise.all([b.call('delegate_model', retry),c.call('delegate_model', retry)]);
  assert.equal(left.call_id, right.call_id); assert.notEqual(left.call_id, lost.call_id);
  const replay = await c.call('delegate_model', retry);
  assert.equal(replay.call_id, left.call_id); assert.equal(replay.status, 'done'); assert.equal(replay.attempt_no, 2);
  const history = await c.call('resume_task', { task_id: ids.task_id });
  assert.equal(history.calls.length, 2); assert.equal(history.events.length, 1); assert.equal(history.events[0].category, 'retry_authorized');
  assert.equal(history.unknown_calls.length, 1); assert.equal(f.requests.length, 2);
});

test('killed owner after dispatch: a fresh process recovers unknown without resending', async t => {
  const f = await fixture(t);
  const a = await f.connect();
  const ids = await a.call('create_task', f.create());
  f.model.mode = 'hold';
  const received = new Promise(resolve => { f.model.received = resolve; });
  const pending = a.call('delegate_model', { ...ids, ...review }).catch(() => {});
  await received;
  process.kill(a.transport.pid, 'SIGKILL'); await pending; f.model.release();
  const b = await f.connect();
  const r = await b.call('resume_task', { task_id: ids.task_id });
  assert.equal(r.unknown_calls.length, 1);
  assert.equal((await b.call('delegate_model', { ...ids, ...review })).status, 'unknown'); assert.equal(f.requests.length, 1);
});

test('sensitive fields, upstream errors and model replies stay out of storage and stderr', async t => {
  const f = await fixture(t);
  const a = await f.connect();
  for (const key of ['title','goal']) await a.call('create_task', { ...f.create(), [key]: secret }, 'sensitive_data');
  const ids = await a.call('create_task', f.create());
  await a.call('record_progress', { ...ids, ...note, evidence: [secret] }, 'sensitive_data');
  const blocked = await a.call('delegate_model', { ...ids, ...review, evidence: [secret] }, 'sensitive_data');
  assert.equal(blocked.field, 'input.evidence[0]'); assert.equal(blocked.rule, 'provider_token');
  await a.call('delegate_model', { ...ids, ...review, evidence: ['Safe excerpt'] }, 'evidence_denied');
  const pending = await a.call('resume_task', { task_id: ids.task_id });
  assert.equal(pending.todo[0].status, 'pending'); assert.equal(pending.calls.length, 0); assert.equal(f.requests.length, 0);
  f.configure({ evidence_worktrees: [f.tree] });
  assert.equal((await a.call('delegate_model', { ...ids, ...review, evidence: ['Safe excerpt'] })).status, 'done');
  assert.equal(f.requests.length, 1);
  for (const mode of ['unsafe','error']) {
    f.model.mode = mode;
    const fresh = await a.call('create_task', f.create());
    const outcome = await a.call('delegate_model', { ...fresh, ...review });
    assert.equal(outcome.status, 'unknown');
    assert.equal(outcome.diagnostic.code, mode === 'unsafe' ? 'sensitive_data' : 'upstream_error');
    assert.equal(JSON.stringify(outcome).includes(secret), false);
  }
  assert.equal(f.requests.length, 3); assert.equal(JSON.stringify(f.requests).includes(secret), false); f.clean();
});

test('missing model key rolls back the claim; changed profiles cannot reuse or retry a paid call', async t => {
  const f = await fixture(t);
  const a = await f.connect();
  const ids = await a.call('create_task', f.create());
  f.configure({ key_env: 'EXAMPLE_UNSET_VARIABLE' });
  await a.call('delegate_model', { ...ids, ...review }, 'missing_key');
  const state = await a.call('resume_task', { task_id: ids.task_id });
  assert.equal(state.calls.length, 0); assert.equal(state.todo[0].status, 'pending');
  assert.equal(f.requests.length, 0);
  f.configure(); f.model.mode = 'disconnect';
  const unknown = await a.call('delegate_model', { ...ids, ...review });
  f.configure({ model: 'different-model' });
  await a.call('delegate_model', { ...ids, ...review }, 'step_conflict');
  await a.call('delegate_model', { ...ids, ...review, retry_of_call_id: unknown.call_id, user_authorization: `RETRY ${unknown.call_id}` }, 'invalid_retry');
  assert.equal(f.requests.length, 1);
});

test('catalog resolves defaults, model aliases and explicit providers at the actual HTTP endpoint', async t => {
  const primary = await fixture(t), secondary = await fixture(t);
  const providers = {
    primary: { base_url: primary.baseURL, key_env: 'FIXTURE_MODEL_KEY', models: ['shared', 'fast'] },
    secondary: { base_url: secondary.baseURL, key_env: 'FIXTURE_MODEL_KEY', models: { shared: 'vendor/shared', specialist: 'vendor/specialist' } }
  };
  const settings = { default: 'primary/shared', roles: { documentation: 'primary/fast' }, providers };
  const configure = () => writeFileSync(join(primary.home, 'config.json'), JSON.stringify(settings));
  configure();
  const session = await primary.connect();
  assert.equal((await session.client.listResources()).resources[0].uri, 'orchestrator://models');
  const resource = await session.client.readResource({ uri: 'orchestrator://models' });
  const view = JSON.parse(resource.contents[0].text);
  assert.deepEqual(view, { default: settings.default, roles: settings.roles, providers: [
    { provider: 'primary', models: ['shared', 'fast'] }, { provider: 'secondary', models: ['shared', 'specialist'] }
  ] });
  async function run(selection) {
    const ids = await session.call('create_task', primary.create());
    return session.call('delegate_model', { ...ids, ...review, ...selection });
  }
  assert.equal((await run({})).model, 'shared');
  assert.equal((await run({ role: 'documentation' })).model, 'fast');
  assert.equal((await run({ model: 'shared' })).endpoint, 'primary');
  assert.equal((await run({ provider: 'secondary' })).model, 'vendor/shared');
  assert.equal((await run({ model: 'specialist' })).endpoint, 'secondary');
  assert.deepEqual(primary.requests.map(r => r.model), ['shared','fast','shared']);
  assert.deepEqual(secondary.requests.map(r => r.model), ['vendor/shared','vendor/specialist']);
  const ids = await session.call('create_task', primary.create());
  settings.providers.third = { ...providers.primary, models: ['specialist'] }; configure();
  await session.call('delegate_model', { ...ids, ...review, model: 'specialist' }, 'ambiguous_provider');
  await session.call('delegate_model', { ...ids, ...review, provider: 'missing' }, 'route_unavailable');
  assert.equal(primary.requests.length + secondary.requests.length, 5);
});

test('changing defaults preserves the provider of an unknown call and its successful replay', async t => {
  const a = await fixture(t), b = await fixture(t);
  const providers = { a: { base_url: a.baseURL, key_env: 'FIXTURE_MODEL_KEY', models: ['same'] },
    b: { base_url: b.baseURL, key_env: 'FIXTURE_MODEL_KEY', models: ['same'] } };
  const configure = d => writeFileSync(join(a.home, 'config.json'), JSON.stringify({ default: d, providers }));
  configure('a/same');
  const s = await a.connect();
  const ids = await s.call('create_task', a.create());
  const input = { ...ids, ...review };
  a.model.mode = 'disconnect';
  const lost = await s.call('delegate_model', input);
  assert.equal(lost.retry_input.provider, 'a'); assert.equal(lost.retry_input.model, 'same');
  configure('b/same'); a.model.mode = 'ok';
  assert.equal((await s.call('delegate_model', input)).call_id, lost.call_id);
  const retry = { ...input, retry_of_call_id: lost.call_id, user_authorization: `RETRY ${lost.call_id}` };
  await s.call('delegate_model', { ...retry, provider: 'b' }, 'invalid_retry');
  const done = await s.call('delegate_model', retry); assert.equal(done.endpoint, 'a');
  assert.equal((await s.call('delegate_model', input)).call_id, done.call_id);
  assert.equal(a.requests.length, 2); assert.equal(b.requests.length, 0);
});
