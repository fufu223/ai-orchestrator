import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import { binding, role, type Binding, type Delegate } from './contract.js';
import { Fault, guard } from './protection.js';

const name = z.string().trim().min(1).max(160);
const providerName = name.regex(/^[\p{L}\p{N}_.-]+$/u);
export const envName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/);
const connection = z.strictObject({
  base_url: z.url(), api_key: z.union([z.literal(''), z.string().trim().min(6)]).optional(), key_env: envName.optional(),
  evidence_worktrees: z.array(z.string()).default([])
});
const directProfile = connection.extend({ alias: providerName.optional(), model: name,
  reasoning_effort: binding.shape.reasoning_effort });
export const routerConfig = z.strictObject({ provider: z.literal('opencode-go'), model: z.literal('jev-1.14'), key_env: envName });
const models = z.union([
  z.array(name).min(1).transform(names => Object.fromEntries(names.map(n => [n, n])) as Record<string, string>),
  z.record(name, z.string().min(1).max(200))
]);
const catalog = z.strictObject({
  providers: z.record(providerName, connection.extend({ models })).default({}),
  default: name.optional(), roles: z.partialRecord(role, z.union([directProfile, name])).default({})
});
type Settings = z.infer<typeof catalog>;
type Connection = z.infer<typeof connection>;

export function configHome() {
  return resolve(process.env.AI_ORCHESTRATOR_HOME || join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'ai-orchestrator'));
}

export function readConfig(dir: string): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8').replace(/^\uFEFF/, '')));
}

function readSettings(dir: string): Settings {
  try {
    const { router, ...json } = readConfig(dir);
    return catalog.parse(json);
  } catch { throw new Fault('provider_unconfigured', 'Check local config.json against the configuration example.'); }
}

function keyFor(profile: Connection) {
  return profile.api_key || (profile.key_env ? process.env[profile.key_env]?.trim() : undefined);
}
export function configuredSecrets(dir: string) {
  const secrets: string[] = [];
  try {
    const config = readConfig(dir);
    const router = routerConfig.safeParse(config.router);
    if (router.success) secrets.push(process.env[router.data.key_env] ?? '');
    // Protect credentials even if another field makes the configuration invalid.
    for (const group of [config.roles, config.providers]) {
      if (!group || typeof group !== 'object') continue;
      for (const entry of Object.values(group)) {
        if (!entry || typeof entry !== 'object') continue;
        if (typeof entry.api_key === 'string') secrets.push(entry.api_key.trim());
        if (envName.safeParse(entry.key_env).success) secrets.push(process.env[entry.key_env]?.trim() ?? '');
      }
    }
  } catch { /* Missing config is reported by the setup check. */ }
  return secrets;
}

function splitDefault(value = '') {
  const slash = value.indexOf('/');
  return slash < 1 || slash === value.length - 1 ? undefined : { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}

export function resolveProfile(dir: string, input: Pick<Delegate, 'role' | 'provider' | 'model'>, pinned?: Binding) {
  if (pinned && pinned.source !== 'local')
    throw new Fault('route_unavailable', 'This workflow uses a retired model source. Start a new task with the local role configuration.');
  const { providers, default: fallback, roles } = readSettings(dir);
  const direct = roles[input.role];
  const providerName = pinned?.provider ?? input.provider;
  const requestedModel = pinned?.model ?? input.model;
  const finish = (profile: Connection, selected: Binding, model: string, selectors: Pick<Delegate, 'provider' | 'model'>) => ({
    model, alias: selected.provider, binding: selected, selectors, base_url: profile.base_url,
    keyEnv: profile.key_env ?? 'local-config', apiKey: keyFor(profile), evidence_worktrees: profile.evidence_worktrees,
    secrets: [...configuredSecrets(dir), keyFor(profile) ?? '']
  });
  if (direct && typeof direct !== 'string') {
    const provider = direct.alias ?? input.role;
    if ((!providerName || providerName === provider) && (!requestedModel || requestedModel === direct.model)) {
      const selected: Binding = { source: 'local', provider, model: direct.model,
        reasoning_effort: pinned ? pinned.reasoning_effort : direct.reasoning_effort };
      return finish(direct, selected, direct.model, {});
    }
  }
  const preferred = splitDefault(typeof direct === 'string' ? direct : fallback);
  const model = requestedModel ?? preferred?.model;
  if (!model) throw new Fault('provider_unconfigured', 'Set base_url, api_key and model for this role in local config.json.');
  const candidates = Object.entries(providers).filter(([, p]) => Object.hasOwn(p.models, model)).map(([id]) => id);
  let provider = providerName ?? preferred?.provider;
  if (requestedModel && !providerName && (!provider || !candidates.includes(provider))) {
    if (candidates.length > 1) throw new Fault('ambiguous_provider', 'Multiple providers offer this model. Select one from orchestrator://models.');
    if (candidates.length === 1) provider = candidates[0];
  }
  if (!provider || !candidates.includes(provider)) throw new Fault('route_unavailable', 'Choose a configured provider/model from orchestrator://models.');
  const connection = providers[provider];
  return finish(connection, { source: 'local', provider, model, reasoning_effort: pinned?.reasoning_effort }, connection.models[model], { provider, model });
}

export function listCatalog(dir: string) {
  const settings = readSettings(dir);
  const roles = Object.fromEntries(Object.entries(settings.roles).map(([r, p]) => [r, typeof p === 'string' ? p : `${p.alias ?? r}/${p.model}`]));
  const result = Object.keys(settings.providers).length ? {
    default: settings.default, roles,
    providers: Object.entries(settings.providers).map(([provider, p]) => ({ provider, models: Object.keys(p.models) }))
  } : { roles };
  // Scan the serialized view as it also contains user-chosen names in JSON keys.
  guard(JSON.stringify(result), 'catalog', configuredSecrets(dir));
  return result;
}
