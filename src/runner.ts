import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { LocalCommand } from './auto-config.js';
import { Fault, guard } from './protection.js';
import { snapshot } from './worktree.js';

const maxOutput = 32_768;
const platformEnv = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_ALL|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => platformEnv.test(key)));

function git(root: string, args: string[], input?: string) {
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
    '-C', root, ...args], { env: cleanEnv(), encoding: 'utf8', timeout: 60_000, maxBuffer: 1_048_576,
    input, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
}

export function createCheckout(dir: string, tree: ReturnType<typeof snapshot>, task: string) {
  const parent = join(dir, 'checkouts');
  mkdirSync(parent, { recursive: true });
  const checkout = join(realpathSync.native(parent), task);
  const withinSource = relative(tree.root, checkout);
  if (!withinSource || (!isAbsolute(withinSource) && withinSource !== '..' && !withinSource.startsWith(`..${sep}`)))
    throw new Fault('checkout_path', 'Place AI_ORCHESTRATOR_HOME outside the source worktree.');
  try {
    if (!existsSync(checkout)) git(tree.root, ['worktree', 'add', '--detach', checkout, tree.head]);
    const current = snapshot(checkout);
    const common = (root: string) => git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
    if (lstatSync(checkout).isSymbolicLink() || current.head !== tree.head || current.changed || common(checkout) !== common(tree.root))
      throw new Error('Unexpected checkout');
    return checkout;
  } catch { throw new Fault('checkout_failed', 'Could not prepare a clean detached checkout from the submitted commit.'); }
}

function stripPatchFence(draft: string): string {
  const normalized = draft.replace(/\r\n/g, '\n').trim();
  const fenced = /^```(?:diff|patch)?[ \t]*\n([\s\S]*?)\n```[ \t]*$/.exec(normalized);
  return (fenced ? fenced[1]! : normalized).trimEnd() + '\n';
}

export function removeCheckout(dir: string, sourceRoot: string, checkoutPath: string): boolean {
  const parent = join(dir, 'checkouts');
  if (!existsSync(parent) || !existsSync(checkoutPath)) return false;
  const checkoutsRoot = realpathSync.native(parent);
  const target = resolve(checkoutPath);
  const rel = relative(checkoutsRoot, target);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`))
    throw new Fault('checkout_path', 'Refusing to remove a directory outside AI_ORCHESTRATOR_HOME/checkouts.');
  try { git(sourceRoot, ['worktree', 'remove', '--force', target]); }
  catch {
    rmSync(target, { recursive: true, force: true });
    try { git(sourceRoot, ['worktree', 'prune']); } catch { /* Source worktree may no longer exist. */ }
  }
  return !existsSync(target);
}

export function applyPatch(root: string, draft: string) {
  const patch = stripPatchFence(draft);
  if (!patch.startsWith('diff --git ') || /^GIT binary patch$|^Binary files |^(?:old mode|new mode|new file mode|deleted file mode) (?!100(?:644|755)$)|^index [0-9a-f]+\.\.[0-9a-f]+ (?!100(?:644|755)$)/m.test(patch))
    throw new Fault('invalid_patch', 'The model must return a Git unified diff for regular text files.');
  try {
    const stats = git(root, ['apply', '--numstat', '-z', '-'], patch).split('\0');
    for (let index = 0; index < stats.length - 1; index++) {
      const match = /^\d+\t\d+\t([^\0]*)$/s.exec(stats[index]);
      if (!match) throw new Error('Unsupported patch entry');
      const paths = match[1] ? [match[1]] : [stats[++index], stats[++index]];
      for (const name of paths) {
        if (!name || name.includes('\\') || !name.split('/').every(segment =>
          segment && segment !== '.' && segment !== '..' && !/^\.git(?:$|[ .:]|~)/i.test(segment))) throw new Error('Invalid path');
        let current = root;
        for (const segment of name.split('/')) {
          current = join(current, segment);
          const entry = lstatSync(current, { throwIfNoEntry: false });
          if (entry?.isSymbolicLink()) throw new Error('Symbolic link');
        }
      }
    }
    git(root, ['apply', '--index', '--check', '-'], patch);
    git(root, ['apply', '--index', '-'], patch);
    return 'Applied the model patch to the isolated task worktree.';
  } catch { throw new Fault('patch_rejected', 'Git rejected the model patch in the isolated checkout.'); }
}

export function writeDraft(root: string, draft: string) {
  if (stripPatchFence(draft).startsWith('diff --git ')) return applyPatch(root, draft);
  const create = (name: string) => {
    writeFileSync(resolve(root, name), draft + '\n', { flag: 'wx' });
    return `Wrote the documentation draft to ${name} in the task worktree.`;
  };
  try { return create('AI-ORCHESTRATOR-NOTES.md'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      try { return create(`AI-ORCHESTRATOR-NOTES-${randomUUID().slice(0, 8)}.md`); }
      catch { /* Fall through to Fault. */ }
    }
    throw new Fault('document_write_failed', 'Could not create AI-ORCHESTRATOR-NOTES.md in the task checkout.');
  }
}

export function changeSummary(root: string) {
  return git(root, ['status', '--short', '--untracked-files=normal']).trim().slice(0, 8000);
}

export async function localCheck(root: string, spec: LocalCommand, secrets: string[] = []) {
  guard([spec.executable, spec.args], 'runner.command', secrets);
  const command = JSON.stringify([spec.executable, ...spec.args]);
  const name = `ai-orchestrator-${randomUUID()}`;
  const env = cleanEnv();
  const docker = 'docker' in spec ? spec.docker : undefined;
  if (docker && /[,\r\n]/.test(root)) throw new Fault('runner_path', 'The task checkout path cannot contain commas or newlines.');
  const args = 'docker' in spec ? ['run', '--rm', '--name', name, '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--pids-limit=128', '--memory=2g', '--tmpfs', '/tmp:rw,nosuid,nodev',
    '--mount', `type=bind,source=${root},target=/workspace`, '--workdir', '/workspace', '--entrypoint', spec.executable,
    spec.image, ...spec.args] : spec.args;
  return await new Promise<{ command: string; exit_code: number; summary: string; output: string }>((resolveResult, reject) => {
    const child = spawn(docker ?? spec.executable, args, { cwd: root, env, shell: false,
      stdio: ['ignore', 'pipe', 'pipe'], timeout: spec.timeout_ms, windowsHide: true });
    const chunks: Buffer[] = [];
    let length = 0;
    const collect = (chunk: Buffer) => {
      const kept = chunk.subarray(0, maxOutput - length);
      if (kept.length) { chunks.push(kept); length += kept.length; }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', () => reject(new Fault('runner_start_failed', 'Could not start the configured verification executable.')));
    child.once('close', (code, signal) => {
      if (code === null) {
        if (docker) {
          try { execFileSync(docker, ['container', 'rm', '-f', name], { env, stdio: 'ignore', timeout: 10_000, windowsHide: true }); }
          catch { /* A container may not have been created. */ }
        }
        reject(new Fault('runner_interrupted', `Verification ended without an exit code${signal ? ` (${signal})` : ''}.`));
        return;
      }
      let output = Buffer.concat(chunks).toString('utf8').trim();
      try { guard(output, 'runner.output', secrets); } catch { output = '[REDACTED]'; }
      resolveResult({ command, exit_code: code, summary: `Configured verification exited with code ${code}.`, output });
    });
  });
}
