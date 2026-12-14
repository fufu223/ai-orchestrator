import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { selectProvider } from '../dist/provider.js';

const chat = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] });
const usage = { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 };
const sse = value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\r\n\r\n`;

async function fixture(t, reply) {
  const home = mkdtempSync(join(tmpdir(), 'ao-stream-'));
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    reply(req, res, JSON.parse(Buffer.concat(chunks).toString()));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    const closed = new Promise(resolve => upstream.close(resolve));
    upstream.closeAllConnections();
    await closed;
    rmSync(home, { recursive: true, force: true });
  });
  return (config, onProgress) => {
    const { path, ...settings } = config;
    writeFileSync(join(home, 'config.json'), JSON.stringify({ roles: { analysis: {
      base_url: `http://127.0.0.1:${upstream.address().port}${path}`,
      endpoint_mode: 'full', model: 'fixture', auth: 'none', ...settings
    } } }));
    return selectProvider(home, { role: 'analysis', goal: 'test', constraints: [], facts: [], evidence: [], question: 'reply' }, home)
      .client(onProgress)();
  };
}

function schedule(res, delay, send) {
  const timer = setTimeout(() => { if (!res.destroyed) send(); }, delay);
  res.once('close', () => clearTimeout(timer));
}

test('role streams collect the complete text and usage for all supported protocols', async t => {
  const received = [];
  const fixtures = {
    '/chat': [chat({ role: 'assistant' }), chat({ reasoning_content: 'private' }), chat({ content: 'hello ' }),
      chat({ content: '世界' }, 'stop'), { choices: [], usage }, '[DONE]'],
    '/responses': [{ type: 'response.reasoning_summary_text.delta', delta: 'private' },
      { type: 'response.output_text.delta', delta: 'hello 世界' },
      { type: 'response.completed', response: { usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 } } }],
    '/messages': [{ type: 'message_start', message: { usage: { input_tokens: 2 } } },
      { type: 'ping' }, { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello 世界' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }, { type: 'message_stop' }],
    '/models/fixture:streamGenerateContent?alt=sse': [
      { candidates: [{ content: { parts: [{ text: 'private', thought: true }, { text: 'hello 世界' }] } }] },
      { candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3, totalTokenCount: 5 } }]
  };
  const call = await fixture(t, (req, res, body) => {
    received.push({ url: req.url, body });
    res.setHeader('content-type', 'text/event-stream; charset=utf-8');
    const events = fixtures[req.url];
    if (!events) { res.writeHead(404); return res.end(req.url); }
    res.end(events.map(sse).join(''));
  });
  for (const [protocol, path] of [['openai_chat', '/chat'], ['openai_responses', '/responses'],
    ['anthropic_messages', '/messages'], ['gemini', '/models/{model}:generateContent']]) {
    const updates = [];
    const result = await call({ path, protocol, stream: true }, at => updates.push(at));
    assert.deepEqual(result, { content: 'hello 世界', usage }, protocol);
    assert.ok(updates.length >= 1);
    const { url, body } = received.at(-1);
    assert.equal(url, protocol === 'gemini' ? '/models/fixture:streamGenerateContent?alt=sse' : path);
    assert.equal(body.stream, protocol === 'gemini' ? undefined : true);
  }
});

test('first response and mid-stream silence expire while incomplete streams retain no success result', async t => {
  const counts = new Map();
  const call = await fixture(t, (req, res) => {
    counts.set(req.url, (counts.get(req.url) ?? 0) + 1);
    if (req.url === '/before-headers') return;
    res.setHeader('content-type', 'text/event-stream');
    const partial = sse(chat({ content: 'partial' }));
    if (req.url === '/truncated') return res.end(partial);
    if (req.url === '/no-finish') return res.end(partial + sse('[DONE]'));
    if (req.url === '/length') return res.end(partial + sse(chat({}, 'length')) + sse('[DONE]'));
    if (req.url === '/stalled') res.write(partial);
    res.write(': ping\n\n');
    const heartbeats = setInterval(() => res.write(': ping\n\n' + sse(chat({ content: '' }))), 400);
    res.once('close', () => clearInterval(heartbeats));
  });
  const cases = new Map([['/before-headers', 'waiting_first_response'], ['/heartbeat-only', 'waiting_first_response'],
    ['/stalled', 'idle_timeout'], ['/truncated', 'stream_incomplete'], ['/no-finish', 'stream_incomplete'], ['/length', 'stream_incomplete']]);
  await Promise.all([...cases].map(async ([path, code]) => {
    const updates = [];
    await assert.rejects(call({ path, stream: true, idle_timeout_ms: 5000 }, at => updates.push(at)), { code });
    assert.equal(updates.length, ['idle_timeout', 'stream_incomplete'].includes(code) ? 1 : 0);
  }));
  assert.equal(counts.size, cases.size);
  assert.ok([...counts.values()].every(count => count === 1));
});

test('production defaults allow a 90-second stream and a 70-second non-streaming reply',
  { skip: !process.env.AI_ORCHESTRATOR_SLOW_TIMEOUT_TESTS, timeout: 120_000 }, async t => {
    const call = await fixture(t, (req, res) => {
      if (req.url === '/nonstream') {
        res.setHeader('content-type', 'application/json');
        schedule(res, 70_000, () => res.end(JSON.stringify({ choices: [{ message: { content: 'slow reply' } }] })));
        return;
      }
      res.setHeader('content-type', 'text/event-stream');
      res.write(': connected\n\n');
      for (let index = 1; index <= 8; index++) schedule(res, index * 10_000, () => res.write(sse(chat({ content: 'a' }))));
      schedule(res, 90_000, () => res.end(sse(chat({ content: 'z' }, 'stop')) + sse('[DONE]')));
    });
    const [stream, nonstream] = await Promise.all([call({ path: '/stream', stream: true }), call({ path: '/nonstream' })]);
    assert.equal(stream.content, 'aaaaaaaaz');
    assert.equal(nonstream.content, 'slow reply');
  });

test('non-SDK HTTP errors surface safe provider hints without leaking error body', async t => {
  const call = await fixture(t, (_req, res) => {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Only streaming is supported for this model.' } }));
  });
  await assert.rejects(
    call({ path: '/chat', protocol: 'openai_responses', stream: false }),
    error => error.status === 400 && /streaming/i.test(error.message)
  );
});

test('throwing onProgress callback does not break an active stream when guarded by caller', async t => {
  const home = mkdtempSync(join(tmpdir(), 'ao-stream-progress-'));
  const upstream = createServer((_req, res) => {
    res.setHeader('content-type', 'text/event-stream');
    res.end(sse(chat({ content: 'ok' }, 'stop')) + sse('[DONE]'));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    const closed = new Promise(resolve => upstream.close(resolve));
    upstream.closeAllConnections();
    await closed;
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ roles: { analysis: {
    base_url: `http://127.0.0.1:${upstream.address().port}/chat`,
    endpoint_mode: 'full', model: 'fixture', auth: 'none', stream: true
  } } }));
  let progressCalls = 0;
  const result = await selectProvider(home, { role: 'analysis', goal: 'test', constraints: [], facts: [], evidence: [], question: 'reply' }, home)
    .client(() => {
      progressCalls++;
      try { throw new Error('SQLITE_BUSY'); } catch { /* mirrors delegation.ts */ }
    })();
  assert.equal(result.content, 'ok');
  assert.equal(progressCalls, 1);
});

test('first_token_timeout_ms separates slow first token wait from mid-stream idle timeout', async t => {
  const call = await fixture(t, (req, res) => {
    res.setHeader('content-type', 'text/event-stream');
    res.write(': connected\n\n');
    if (req.url === '/slow-first-ok') {
      schedule(res, 5300, () => res.end(sse(chat({ content: 'ready' }, 'stop')) + sse('[DONE]')));
      return;
    }
    if (req.url === '/mid-stall') {
      schedule(res, 100, () => res.write(sse(chat({ content: 'head' }))));
    }
  });
  const [ok, stalled] = await Promise.allSettled([
    call({ path: '/slow-first-ok', stream: true, idle_timeout_ms: 5000, first_token_timeout_ms: 6500 }),
    call({ path: '/mid-stall', stream: true, idle_timeout_ms: 5000, first_token_timeout_ms: 15000 })
  ]);
  assert.equal(ok.status, 'fulfilled');
  assert.equal(ok.value.content, 'ready');
  assert.equal(stalled.status, 'rejected');
  assert.equal(stalled.reason.code, 'idle_timeout');
});
