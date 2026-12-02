import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRole, checkRouter, rolesInOrder } from './auto-config.js';
import { configHome, readConfig } from './catalog.js';
import { Fault } from './protection.js';

const dir = configHome();
const configFile = join(dir, 'config.json');

function save(path: string, data: Record<string, unknown>) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(temp, path);
}

function show() {
  let missing = false;
  const router = checkRouter(dir);
  if (router.issue) { missing = true; console.log(`Pending: ${router.issue.path} / ${router.issue.field}. ${router.issue.message}`); }
  else console.log(`Configured: router ${router.config.provider}/${router.config.model}`);
  for (const name of rolesInOrder) {
    const result = checkRole(dir, name);
    if ('issue' in result) {
      if (name === 'analysis') missing = true;
      console.log(`${name === 'analysis' ? 'Pending' : 'Optional'}: ${result.issue.field}. ${result.issue.message}`);
    } else console.log(`Configured: ${name} ${result.binding.provider}/${result.binding.model}`);
  }
  console.log(`Model settings: ${configFile}`);
  console.log('Edit local config.json. Set roles.<role>.base_url, api_key and model. Run npm run setup -- check to validate.');
  return missing;
}

function configure() {
  const config = existsSync(configFile) ? readConfig(dir) : {};
  const next = { ...config,
    router: config.router ?? { provider: 'opencode-go', model: 'jev-1.14', key_env: 'OPENCODE_GO_API_KEY' },
    roles: config.roles ?? (config.providers ? {} : { analysis: { base_url: 'https://provider.example.invalid/v1', api_key: '', model: 'your-model-id' } })
  };
  if (!Object.hasOwn(config, 'router') || !Object.hasOwn(config, 'roles')) save(configFile, next);
}

function install() {
  const codex = process.env.AI_ORCHESTRATOR_CODEX || 'codex';
  const run = (args: string[]) => spawnSync(codex, args, { windowsHide: true, stdio: 'pipe', encoding: 'utf8' });
  // Preserve the existing registration, including forwarded environment variables.
  const current = run(['mcp', 'get', '--json', 'ai-orchestrator']);
  if (current.error) throw new Fault('install_failed', 'Could not run the Codex CLI. Make sure codex is installed and on PATH.');
  if (current.status === 0) {
    const transport = JSON.parse(current.stdout).transport;
    if (transport?.type === 'stdio' && typeof transport.command === 'string' && isAbsolute(transport.command) && !existsSync(transport.command)) {
      throw new Fault('install_failed', `The existing Codex MCP command is missing: ${transport.command}. Update its command to ${process.execPath} and keep its environment settings.`);
    }
    console.log('Existing Codex MCP registration kept.');
  } else {
    const server = fileURLToPath(new URL('./server.js', import.meta.url));
    const result = run(['mcp', 'add', 'ai-orchestrator', '--env', `AI_ORCHESTRATOR_HOME=${dir}`, '--', process.execPath, server]);
    if (result.status !== 0) throw new Fault('install_failed', 'Codex did not register the MCP server. Check codex mcp add --help.');
  }
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!['install', 'configure', 'check'].includes(command))
    throw new Fault('usage', 'Use npm run setup -- install|configure|check [--worktree <absolute path>] [--skip-model-config].');
  let skip = false;
  let legacyWorktree = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--skip-model-config' && command === 'install' && !skip) skip = true;
    // Accept older setup commands without putting settings into the supplied worktree.
    else if (args[i] === '--worktree' && !legacyWorktree && args[i + 1] && isAbsolute(args[i + 1])) { legacyWorktree = true; i++; }
    else throw new Fault('usage', 'Unexpected flag. Use install --skip-model-config for registration only.');
  }
  if (command === 'install') install();
  if (command === 'configure' || (command === 'install' && !skip)) configure();
  const pending = show();
  if (command === 'install') {
    console.log(pending ? 'MCP registered. Model configuration pending.' : 'MCP registered. Model configuration complete.');
    console.log('Start the separate worker with npm run worker. Restart Codex to refresh its MCP tools.');
  } else if (command === 'check' && pending) process.exitCode = 1;
}

try { main(); } catch (err) {
  console.error(err instanceof Fault ? err.message : `Could not read or save settings. Check ${configFile}.`);
  process.exitCode = 1;
}
