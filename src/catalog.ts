import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { role, type Delegate } from './contract.js';
import { Fault, guard } from './protection.js';

const name = z.string().trim().min(1).max(160);
const providerName = name.regex(/^[\p{L}\p{N}_.-]+$/u);
const connection = z.strictObject({
  base_url: z.url(), key_env: z.string().regex(/^[A-Z_][A-Z0-9_]*$/),
  evidence_worktrees: z.array(z.string()).default([])
});
const legacyProfile = connection.extend({ alias: z.string().regex(/^[\w.-]{1,80}$/), model: z.string().min(1).max(200) });
const legacy = z.strictObject({ roles: z.partialRecord(role, legacyProfile) });
const models = z.union([
  z.array(name).min(1).transform(names => Object.fromEntries(names.map(n => [n, n])) as Record<string, string>),
  z.record(name, z.string().min(1).max(200))
]);
const catalog = z.strictObject({
  providers: z.record(providerName, connection.extend({ models })),
  default: name, roles: z.partialRecord(role, name).default({})
});
type Settings = z.infer<typeof catalog> | z.infer<typeof legacy>;

function readSettings(dir: string): Settings {
  try {
    const json = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
    return Object.hasOwn(json, 'providers') ? catalog.parse(json) : legacy.parse(json);
  } catch { throw new Fault('provider_unconfigured', 'Check local config.json against the configuration example.'); }
}

function keys(settings: Settings) {
  const connections = 'providers' in settings ? Object.values(settings.providers) : Object.values(settings.roles);
  return connections.flatMap(p => process.env[p.key_env] || []);
}
export function configuredSecrets(dir: string) {
  try { return keys(readSettings(dir)); } catch { return []; }
}

function splitDefault(value: string) {
  const slash = value.indexOf('/');
  if (slash < 1 || slash === value.length - 1) throw new Fault('provider_unconfigured', 'Specify the default as provider/model.');
  return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}

export function resolveProfile(dir: string, input: Pick<Delegate, 'role' | 'provider' | 'model'>) {
  const settings = readSettings(dir);
  const secrets = keys(settings);
  if (!('providers' in settings)) {
    const profile = settings.roles[input.role];
    if (!profile) throw new Fault('provider_unconfigured', 'Configure this role in config.json.');
    if ((input.provider && input.provider !== profile.alias) || (input.model && input.model !== profile.model))
      throw new Fault('route_unavailable', 'This role has one legacy profile. Configure a provider catalog for additional choices.');
    return { ...profile, selectors: {}, secrets };
  }
  const { providers } = settings;
  const preferred = splitDefault(settings.roles[input.role] ?? settings.default);
  const model = input.model ?? preferred.model;
  const candidates = Object.entries(providers).filter(([, p]) => Object.hasOwn(p.models, model)).map(([id]) => id);
  let provider = input.provider ?? preferred.provider;
  if (input.model && !input.provider && !candidates.includes(provider)) {
    if (candidates.length > 1) throw new Fault('ambiguous_provider', 'Multiple providers offer this model. Select one from orchestrator://models.');
    if (candidates.length === 1) provider = candidates[0];
  }
  if (!candidates.includes(provider)) throw new Fault('route_unavailable', 'Choose a configured provider/model from orchestrator://models.');
  const connection = providers[provider];
  return { ...connection, alias: provider, model: connection.models[model], selectors: { provider, model }, secrets };
}

export function listCatalog(dir: string) {
  const settings = readSettings(dir);
  const result = 'providers' in settings ? {
    default: settings.default, roles: settings.roles,
    providers: Object.entries(settings.providers).map(([provider, p]) => ({ provider, models: Object.keys(p.models) }))
  } : {
    roles: Object.fromEntries(Object.entries(settings.roles).map(([r, p]) => [r, `${p.alias}/${p.model}`]))
  };
  // Scan the serialized view as it also contains user-chosen names in JSON keys.
  guard(JSON.stringify(result), 'catalog', keys(settings));
  return result;
}
