import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRole, checkRouter, rolesInOrder } from './auto-config.js';
import { configHome, defaultRouter, listRouterSettings, readConfig, saveRouterSettings } from './catalog.js';
import { openStore } from './database.js';
import { Fault } from './protection.js';
import { removeCheckout } from './runner.js';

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
    router: config.router ?? defaultRouter,
    roles: config.roles ?? (config.providers ? {} : { analysis: { base_url: 'https://provider.example.invalid/v1', api_key: '', model: 'your-model-id' } })
  };
  if (!Object.hasOwn(config, 'router') || !Object.hasOwn(config, 'roles')) save(configFile, next);
}

function connection() {
  return { command: process.execPath, args: [fileURLToPath(new URL('./server.js', import.meta.url))],
    env: { AI_ORCHESTRATOR_HOME: dir } };
}

function importRouterKey(proxyUrl?: string) {
  configure();
  const settings = listRouterSettings(dir);
  const apiKey = settings.key_source === 'local' ? undefined : process.env[settings.key_env]?.trim();
  if (!apiKey && settings.key_source !== 'local') throw new Fault('missing_key', `Set ${settings.key_env} before importing the Router key.`);
  saveRouterSettings(dir, { revision: settings.revision, ...(apiKey ? { api_key: apiKey } : {}),
    ...(proxyUrl === undefined ? {} : { proxy_url: proxyUrl }) });
  console.log('Shared Router settings saved.');
}

function install() {
  const codex = process.env.AI_ORCHESTRATOR_CODEX || 'codex';
  const run = (args: string[]) => spawnSync(codex, args, { windowsHide: true, stdio: 'pipe', encoding: 'utf8' });
  // Preserve the existing registration, including forwarded environment variables.
  const current = run(['mcp', 'get', '--json', 'ai-orchestrator']);
  if (current.error) throw new Fault('install_failed', 'Could not run the Codex CLI. Make sure codex is installed and on PATH.');
  if (current.status === 0) {
    const { command, args, env } = connection();
    const transport = JSON.parse(current.stdout).transport;
    const registeredArgs = Array.isArray(transport?.args) ? transport.args : [];
    const registeredEnv = transport?.env ?? {};
    if (transport?.type !== 'stdio' || typeof transport.command !== 'string' || resolve(transport.command) !== resolve(command) ||
        JSON.stringify(registeredArgs) !== JSON.stringify(args) || registeredEnv.AI_ORCHESTRATOR_HOME !== env.AI_ORCHESTRATOR_HOME) {
      throw new Fault('registration_mismatch', 'The existing MCP registration does not point to this shared local build. Replace it with `setup connection` output in user-level MCP settings.');
    }
    console.log('Shared user-level Codex MCP registration is current.');
  } else {
    const { command, args, env } = connection();
    const result = run(['mcp', 'add', 'ai-orchestrator', '--env', `AI_ORCHESTRATOR_HOME=${env.AI_ORCHESTRATOR_HOME}`, '--', command, ...args]);
    if (result.status !== 0) throw new Fault('install_failed', 'Codex did not register the MCP server. Check codex mcp add --help.');
  }
}

function pruneCheckouts() {
  const db = openStore(dir);
  try {
    const rows = db.prepare(`SELECT a.checkout, json_extract(t.snapshot,'$.root') AS root
      FROM automation a JOIN tasks t ON t.id=a.task_id
      WHERE a.checkout IS NOT NULL AND a.status IN ('done','failed')`).all() as { checkout: string; root: string }[];
    let removed = 0;
    for (const row of rows) {
      try { if (removeCheckout(dir, String(row.root ?? ''), String(row.checkout))) removed++; }
      catch { /* Skip checkouts that cannot be verified or are locked. */ }
    }
    console.log(`Pruned ${removed} completed or failed task checkout(s).`);
  } finally { db.close(); }
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'connection' && !args.length) {
    console.log(JSON.stringify(connection(), null, 2));
    return;
  }
  if (command === 'prune-checkouts' && !args.length) {
    pruneCheckouts();
    return;
  }
  if (command === 'import-router-key' && (args.length === 0 || (args.length === 2 && args[0] === '--proxy'))) {
    importRouterKey(args[1]);
    return;
  }
  if (!['install', 'configure', 'check'].includes(command))
    throw new Fault('usage', 'Use npm run setup -- install|configure|check|connection|prune-checkouts|import-router-key [--proxy <url>].');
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
