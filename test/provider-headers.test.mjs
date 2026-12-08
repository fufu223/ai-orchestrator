import assert from 'node:assert/strict';
import test from 'node:test';
import { gatewayHeaders } from '../dist/model-endpoint.js';
import { probeModelConnection } from '../dist/provider-probe.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('gateway headers are only added for OpenCode Go routes', () => {
  assert.deepEqual(gatewayHeaders(new URL('https://api.tokendos.com/v1')), {});
  const go = gatewayHeaders(new URL('https://opencode.ai/inference/go/openai/v1'), 'task-123');
  assert.equal(go['x-opencode-session'], 'task-123');
  assert.equal(go['User-Agent'], 'ai-orchestrator/1.0.0');
  const generated = gatewayHeaders(new URL('https://opencode.ai/zen/go/v1'))['x-opencode-session'];
  assert.match(generated, uuid);
});

test('connection probe sends the OpenCode Go session header', async () => {
  const seen = [];
  const send = async (url, init) => {
    seen.push({ url: String(url), headers: init.headers });
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }), {
      status: 200, headers: { 'content-type': 'application/json' }
    });
  };
  const result = await probeModelConnection({
    base_url: 'https://opencode.ai/inference/go/openai/v1', protocol: 'openai_chat', auth: 'bearer',
    endpoint_mode: 'base', model: 'deepseek-v4.1-flash', apiKey: 'sk-test-fixture-key', secrets: []
  }, send);
  assert.equal(result.ok, true);
  assert.equal(seen[0].url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
  assert.match(seen[0].headers['x-opencode-session'], uuid);
  assert.equal(seen[0].headers.Authorization, 'Bearer sk-test-fixture-key');
});

test('connection probe surfaces the upstream error code without leaking free text', async () => {
  const send = async () => new Response(JSON.stringify({ type: 'error',
    error: { type: 'MissingSessionID', message: 'Request is missing x-opencode-session sk-secret-fixture' } }),
    { status: 400, headers: { 'content-type': 'application/json' } });
  await assert.rejects(
    probeModelConnection({ base_url: 'https://api.example.com/v1', protocol: 'openai_chat', auth: 'bearer',
      endpoint_mode: 'base', model: 'example-model', apiKey: 'sk-secret-fixture', secrets: [] }, send),
    error => {
      assert.equal(error.code, 'probe_upstream');
      assert.match(error.message, /HTTP 400/);
      assert.match(error.message, /MissingSessionID/);
      assert.ok(!error.message.includes('Request is missing'));
      assert.ok(!error.message.includes('sk-secret-fixture'));
      return true;
    }
  );
});
