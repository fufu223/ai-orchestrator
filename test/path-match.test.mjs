import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRunner } from '../dist/auto-config.js';
import { canonicalPath, samePath } from '../dist/path-match.js';

const windows = process.platform === 'win32';

function shortPathOf(target) {
  // 含空格的路径无法安全塞进 for 命令，直接退化为长名（调用方会跳过）
  if (/\s/.test(target)) return target;
  const out = execFileSync('cmd', ['/c', `for %I in (${target}) do @echo %~sI`], { encoding: 'utf8' });
  return out.trim();
}

test('canonicalPath folds separators and case so one directory matches itself', t => {
  const root = mkdtempSync(join(tmpdir(), 'ao-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const tree = join(root, 'tree');
  mkdirSync(tree);

  assert.equal(samePath(tree, tree), true);
  assert.equal(samePath(tree, join(tree, '..', 'tree')), true);
  assert.equal(canonicalPath(tree), canonicalPath(tree.toUpperCase()));
  assert.equal(samePath(tree, join(root, 'other')), false);
});

test('runner lookup matches the 8.3 short name written by a Windows runner', t => {
  if (!windows) return t.skip('Windows 短名只在 win32 存在');
  const root = mkdtempSync(join(tmpdir(), 'ao-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

  const tree = join(root, 'repo');
  mkdirSync(tree);
  const short = shortPathOf(tree);
  if (short.toLowerCase() === tree.toLowerCase()) return t.skip('本机未启用 8.3 短名');

  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'runners.json'), JSON.stringify({
    [short]: { check: { executable: process.execPath, args: ['--version'], timeout_ms: 30_000 } },
  }));

  // 配置里写短名、运行时拿长名：修复前这里会退化成 runner_required
  const found = checkRunner(home, tree, 'check');
  assert.ok(found.command, JSON.stringify(found.issue));
  assert.equal(found.command.executable, process.execPath);

  // 反向：配置里写长名、运行时拿短名
  writeFileSync(join(home, 'runners.json'), JSON.stringify({
    [tree]: { check: { executable: process.execPath, args: ['--version'], timeout_ms: 30_000 } },
  }));
  const reverse = checkRunner(home, short, 'check');
  assert.ok(reverse.command, JSON.stringify(reverse.issue));
});
