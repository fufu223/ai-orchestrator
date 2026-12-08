import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analysisResponse, captureAnalysisEvidence } from '../dist/analysis.js';

function withTree(fn) {
  const root = mkdtempSync(join(tmpdir(), 'analysis-evidence-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'example.ts'), 'export const marker = "root-scope-evidence";\n');
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('empty search scopes from the model normalize to repository root', () => {
  for (const kind of ['search_files', 'search_text']) {
    const parsed = analysisResponse(JSON.stringify({ outcome: 'need_evidence', requests: [{ kind, query: 'example', path: '', max_results: 50 }] }), []);
    assert.equal(parsed.outcome, 'need_evidence');
    assert.equal(parsed.requests[0].path, '.');
    assert.equal(parsed.requests[0].max_results, 20);
  }
});

test('root-scoped file and text searches capture bounded evidence', () => {
  withTree(root => {
    const fileRequest = analysisResponse(JSON.stringify({ outcome: 'need_evidence', requests: [
      { kind: 'search_files', query: 'example', path: '' }
    ] }), []);
    assert.deepEqual(captureAnalysisEvidence(root, fileRequest.requests, 'E1-'), [
      { ref: 'E1-1', source: 'src/example.ts', text: 'src/example.ts' }
    ]);

    const textRequest = analysisResponse(JSON.stringify({ outcome: 'need_evidence', requests: [
      { kind: 'search_text', query: 'root-scope-evidence', path: '' }
    ] }), []);
    const evidence = captureAnalysisEvidence(root, textRequest.requests, 'E2-');
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].source, 'src/example.ts');
    assert.match(evidence[0].text, /root-scope-evidence/);
    assert.ok(evidence[0].text.length <= 16_000);
  });
});

test('root normalization leaves unsafe paths, limits, and read_file validation intact', () => {
  for (const request of [
    { kind: 'search_text', query: 'x', path: '../outside' },
    { kind: 'search_files', query: 'x', path: 'src', max_results: 0 },
    { kind: 'read_file', path: '' }
  ]) {
    assert.throws(() => analysisResponse(JSON.stringify({ outcome: 'need_evidence', requests: [request] }), []),
      error => error.code === 'analysis_result_invalid');
  }
});

test('captureAnalysisEvidence validates request bounds, skips build dirs, and tolerates single-file issues', () => {
  withTree(root => {
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'pkg', 'index.ts'), 'export const marker = "root-scope-evidence";\n');
    writeFileSync(join(root, 'dist', 'bundle.js'), 'export const marker = "root-scope-evidence";\n');
    writeFileSync(join(root, 'src', 'config-sample.ts'), 'export const leaked = "api_key=fixture_secret_99999";\n');
    writeFileSync(join(root, 'Dockerfile'), 'FROM node:24-alpine\n');

    const tooMany = Array.from({ length: 13 }, () => ({ kind: 'read_file', path: 'src/example.ts' }));
    assert.throws(() => captureAnalysisEvidence(root, tooMany, 'E1-'), error => error.code === 'analysis_result_invalid');
    assert.throws(() => captureAnalysisEvidence(root, [{ kind: 'read_file', path: 'src/example.ts' }], 'bad prefix'),
      error => error.code === 'analysis_result_invalid');

    const search = captureAnalysisEvidence(root, [{ kind: 'search_text', query: 'root-scope-evidence', path: '.' }], 'E1-');
    assert.deepEqual(search.map(item => item.source), ['src/example.ts']);

    const reads = captureAnalysisEvidence(root, [
      { kind: 'read_file', path: 'Dockerfile' },
      { kind: 'read_file', path: 'src/missing.ts' },
      { kind: 'read_file', path: 'src/config-sample.ts' }
    ], 'E2-');
    assert.equal(reads.length, 3);
    assert.match(reads[0].text, /FROM node:24-alpine/);
    assert.match(reads[1].text, /^\[Unavailable:/);
    assert.match(reads[2].text, /^\[Unavailable:/);
  });
});

test('analysisResponse tolerates brief prose preamble or fenced JSON while rejecting non-JSON prose', () => {
  const withPreamble = '目录遍历主体尚未包含在现有证据片段里。{"outcome":"need_evidence","requests":[{"kind":"read_file","path":"src/analysis.ts"}]}';
  const parsedPreamble = analysisResponse(withPreamble, []);
  assert.equal(parsedPreamble.outcome, 'need_evidence');
  assert.equal(parsedPreamble.requests[0].path, 'src/analysis.ts');

  const withFencedBlock = 'Here is the result:\n```json\n{"outcome":"analysis_complete","conclusion":"Done.","evidence_refs":[],"hypotheses":[],"open_questions":[]}\n```';
  const parsedFence = analysisResponse(withFencedBlock, []);
  assert.equal(parsedFence.outcome, 'analysis_complete');
  assert.equal(parsedFence.conclusion, 'Done.');

  assert.throws(() => analysisResponse('First inspect the repository, then provide a conclusion.', []),
    error => error.code === 'analysis_result_invalid');
  assert.throws(() => analysisResponse('No valid outcome here {"foo": 1}', []),
    error => error.code === 'analysis_result_invalid');
});
