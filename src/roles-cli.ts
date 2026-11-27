import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { binding, role } from './contract.js';
import { managedCatalog, managedProfile, projectRoles, roleFile } from './managed.js';
import { snapshot } from './worktree.js';
import { Fault } from './protection.js';

try {
  const [command, path, roleName, source, provider, model, reasoning_effort] = process.argv.slice(2);
  if (command === 'list') console.log(JSON.stringify(managedCatalog(), null, 2));
  else if ((command === 'show' || command === 'set') && path) {
    const root = snapshot(path).root;
    const file = join(root, roleFile);
    const roles = existsSync(file) ? projectRoles(root) : {};
    if (command === 'set') {
      const selection = binding.parse({ source, provider, model, reasoning_effort });
      managedProfile(selection);
      roles[role.parse(roleName)] = selection;
      const tmp = `${file}.${randomUUID()}.tmp`;
      writeFileSync(tmp, JSON.stringify({ roles }, null, 2) + '\n', { flag: 'wx' });
      renameSync(tmp, file);
    }
    console.log(JSON.stringify(roles, null, 2));
  } else throw new Fault('invalid_input', 'Usage: roles list | show <absolute worktree> | set <absolute worktree> <role> <source> <provider-id> <model> [reasoning_effort]');
} catch (err) {
  console.error(err instanceof Fault ? err.message : 'Check role parameters, manager files and worktree.');
  process.exitCode = 1;
}
