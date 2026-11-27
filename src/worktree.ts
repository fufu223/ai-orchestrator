import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { Fault, fingerprint, guard } from './protection.js';

export function snapshot(path: string) {
  if (!isAbsolute(path)) throw new Fault('invalid_worktree', 'Use an absolute Git worktree path.');
  const git = (...args: string[]) => execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', path, ...args],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let result;
  try {
    const root = realpathSync.native(git('rev-parse', '--show-toplevel').trim());
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    const head = git('rev-parse', '--verify', 'HEAD').trim();
    const status = git('status', '--porcelain=v1', '-z', '--untracked-files=normal', '--no-renames');
    const changed = status.split('\0').filter(Boolean).length;
    result = { root, branch, head, changed, status_digest: fingerprint(status) };
  } catch { throw new Fault('worktree_unavailable', 'Check the worktree path, Git installation and initial commit.'); }
  guard(result, 'worktree');
  return result;
}
