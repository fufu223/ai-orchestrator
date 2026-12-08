import { readFileSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { z } from 'zod';
import { readConfig, resolveProfile, routerConfig, routerKey } from './catalog.js';
import { role, type Binding, type Role } from './contract.js';
import { guard, Fault } from './protection.js';
import { validateEndpoint } from './provider.js';

export const rolesInOrder = role.options;
export type ConfigIssue = { path: string; field: string; message: string; role?: Role };
export const configureCommand = 'npm run setup -- configure';

function readObject(path: string): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function checkRouter(dir: string, requireKey = true) {
  const path = join(dir, 'config.json');
  let config;
  try { config = readConfig(dir); }
  catch { return { issue: { path, field: 'router', message: 'Create or repair config.json as a JSON object.' } }; }
  const parsed = routerConfig.safeParse(config.router ?? {});
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join('.');
    return { issue: { path, field: field ? `router.${field}` : 'router',
      message: 'Repair Router settings in the local config. Use an HTTP(S) proxy address without credentials.' } };
  }
  const key = routerKey(parsed.data);
  if (!key && requireKey) return { issue: { path, field: 'router.key_env', message: `Save the Router API key in Web settings or set ${parsed.data.key_env} in the process environment.` } };
  return { config: parsed.data, key };
}

export function checkRole(dir: string, name: Role, pinned?: Binding, requireKey = true): { issue: ConfigIssue } | { binding: Binding } {
  const path = join(dir, 'config.json');
  try {
    const profile = resolveProfile(dir, { role: name }, pinned);
    guard([profile.binding, profile.model, profile.base_url], 'role', profile.secrets);
    validateEndpoint(profile.base_url);
    if (requireKey && profile.auth !== 'none' && !profile.apiKey)
      return { issue: { path, field: `roles.${name}.api_key`, role: name, message: 'Fill in the API key in local config.json.' } };
    return { binding: profile.binding };
  } catch (err) {
    const message = err instanceof Fault ? err.message : 'Check base_url, api_key and model in local config.json.';
    return { issue: { path, field: `roles.${name}`, role: name, message } };
  }
}

const command = z.strictObject({ executable: z.string().refine(isAbsolute), args: z.array(z.string().max(4000)).max(40).default([]),
  timeout_ms: z.number().int().min(100).max(600_000).default(120_000) });
const container = z.strictObject({ docker: z.string().refine(isAbsolute), image: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/),
  executable: z.string().min(1).refine(value => !value.startsWith('-')), args: z.array(z.string().max(4000)).max(40).default([]),
  timeout_ms: z.number().int().min(100).max(600_000).default(120_000) });
const runnerConfig = z.strictObject({ check: command.optional(), test: container.optional() });
export type LocalCommand = z.output<typeof command> | z.output<typeof container>;

const comparable = (v: string) => process.platform === 'win32' ? normalize(v).toLowerCase() : normalize(v);

export function checkRunner(dir: string, root: string, type: 'check' | 'test') {
  const path = join(dir, 'runners.json');
  try {
    const entries = readObject(path);
    const target = comparable(root);
    const raw = Object.hasOwn(entries, root) ? entries[root]
      : Object.entries(entries).find(([key]) => comparable(key) === target)?.[1];
    const parsed = runnerConfig.parse(raw);
    if (parsed[type]) return { command: parsed[type] };
  } catch { /* Report a concrete setup location for missing or invalid entries. */ }
  return { issue: { path, field: `${root}.${type}`, message: type === 'test'
    ? 'Set docker (absolute CLI path), image (local image), executable (in container), args and optional timeout_ms.'
    : 'Add a trusted executable (absolute path), args array and optional timeout_ms.' } };
}
