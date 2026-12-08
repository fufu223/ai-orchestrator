import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guard, redact } from '../dist/protection.js';

test('ordinary English geometry text is not mistaken for an HTTP Basic credential', () => {
  assert.doesNotThrow(() => guard('Return one short sentence confirming the basic geometric fact.', 'input'));
  assert.equal(redact('Check the basic geometric fact.'), 'Check the basic geometric fact.');
});

test('actual bearer and Authorization Basic headers remain blocked and redacted', () => {
  assert.throws(() => guard('Bearer fixture-auth-token'), error => error.rule === 'auth_header');
  assert.throws(() => guard('Authorization: Basic Zml4dHVyZQ=='), error => error.rule === 'auth_header');
  assert.equal(redact('Authorization: Basic Zml4dHVyZQ=='), '[REDACTED]');
});

test('source code annotations and property expressions are not mistaken for credentials', () => {
  for (const snippet of [
    'const next = { api_key: literal, password: string, authorization: header };',
    'api_key: apiKey.optional(), password: config.password, cookie: req.headers.cookie',
    '{ api_key: "" }'
  ]) {
    assert.doesNotThrow(() => guard(snippet, 'input'));
    assert.equal(redact(snippet), snippet);
  }
});

test('real quoted and high-entropy unquoted credential assignments remain blocked and redacted', () => {
  for (const secret of [
    'api_key="real-secret-token-12345"',
    'password=mySecret999',
    'Cookie: session=abcdef123456'
  ]) {
    assert.throws(() => guard(secret, 'input'), error => error.rule === 'credential_assignment');
    assert.equal(redact(secret), '[REDACTED]');
  }
});
