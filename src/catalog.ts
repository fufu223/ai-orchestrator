import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import { binding, role, type Binding, type Delegate, type Role } from './contract.js';
import { Fault, guard } from './protection.js';
import { authModes, endpointModes, protocols, validateEndpoint } from './model-endpoint.js';

const name = z.string().trim().min(1).max(160);
const providerName = name.regex(/^[\p{L}\p{N}_.-]+$/u);
export const envName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/);
const streamMode = z.boolean();
const idleTimeout = z.number().int().min(5_000).max(600_000);
const firstTokenTimeout = z.number().int().min(5_000).max(1_800_000);
const requestTimeout = z.number().int().min(45_000).max(1_800_000);
const connection = z.strictObject({
  base_url: z.url(), api_key: z.union([z.literal(''), z.string().trim().min(6)]).optional(), key_env: envName.optional(),
  evidence_worktrees: z.array(z.string()).default([]),
  stream: streamMode.default(false), idle_timeout_ms: idleTimeout.default(45_000),
  first_token_timeout_ms: firstTokenTimeout.optional(),
  request_timeout_ms: requestTimeout.default(180_000),
  protocol: z.enum(protocols).default('openai_chat'), auth: z.enum(authModes).default('auto'),
  endpoint_mode: z.enum(endpointModes).default('base')
});
const directProfile = connection.extend({ alias: providerName.optional(), model: name,
  reasoning_effort: binding.shape.reasoning_effort });
export const defaultRouter = { provider: 'opencode-go', model: 'jev-1.14', key_env: 'OPENCODE_GO_API_KEY' } as const;
const apiKey = z.string().trim().min(6).max(4096).regex(/^[\x21-\x7e]+$/);
const proxyUrl = z.string().trim().max(2048).superRefine((value, ctx) => {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || value.includes('?') || value.includes('#')) throw new Error();
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Use an HTTP(S) proxy URL with no credentials, path, query or fragment.' });
  }
}).transform(value => new URL(value).origin);
export const routerConfig = z.strictObject({
  provider: z.literal(defaultRouter.provider).default(defaultRouter.provider),
  model: z.literal(defaultRouter.model).default(defaultRouter.model),
  key_env: envName.default(defaultRouter.key_env),
  api_key: apiKey.optional(),
  proxy_url: proxyUrl.optional()
});
export type RouterConfig = z.output<typeof routerConfig>;
export const routerKey = (router: RouterConfig) => router.api_key || process.env[router.key_env]?.trim();
const models = z.union([
  z.array(name).min(1).transform(names => Object.fromEntries(names.map(n => [n, n])) as Record<string, string>),
  z.record(name, z.string().min(1).max(200))
]);
const roleModel = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('direct'), model: name }),
  z.strictObject({ kind: z.literal('catalog'), provider: providerName, model: name })
]);
const roleModelUpdate = z.strictObject({
  revision: z.string().regex(/^[0-9a-f]{64}$/), roles: z.partialRecord(role, roleModel.nullable())
});
const catalog = z.strictObject({
  providers: z.record(providerName, connection.extend({ models, label: name.optional() })).default({}),
  default: name.optional(), roles: z.partialRecord(role, z.union([directProfile, name])).default({}),
  role_models: z.partialRecord(role, roleModel).default({})
});
type Settings = z.infer<typeof catalog>;
type Connection = z.infer<typeof connection>;
const revisionKey = randomBytes(32);

export function configHome() {
  const override = process.env.AI_ORCHESTRATOR_HOME?.trim();
  if (override && !isAbsolute(override)) throw new Fault('config_path', 'AI_ORCHESTRATOR_HOME must be an absolute path.');
  return resolve(override || join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'ai-orchestrator'));
}

function parseConfig(raw: string) {
  return z.record(z.string(), z.unknown()).parse(JSON.parse(raw.replace(/^\uFEFF/, '')));
}

export function readConfig(dir: string): Record<string, unknown> {
  return parseConfig(readFileSync(join(dir, 'config.json'), 'utf8'));
}

function parseSettings(config: Record<string, unknown>): Settings {
  const { router, ...json } = config;
  return catalog.parse(json);
}

function readSettings(dir: string): Settings {
  try { return parseSettings(readConfig(dir)); }
  catch { throw new Fault('provider_unconfigured', 'Check local config.json against the configuration example.'); }
}

function keyFor(profile: Connection) {
  return profile.api_key || (profile.key_env ? process.env[profile.key_env]?.trim() : undefined);
}
export function configuredSecrets(dir: string) {
  const secrets: string[] = [];
  try {
    const config = readConfig(dir);
    const router = z.object({ api_key: z.string().optional(), key_env: envName.optional() }).safeParse(config.router ?? {});
    if (router.success) secrets.push(router.data.api_key?.trim() ?? '', process.env[router.data.key_env ?? defaultRouter.key_env]?.trim() ?? '');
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

function providerHasModel(settings: Settings, provider: string, model: string) {
  return Object.hasOwn(settings.providers, provider) && Object.hasOwn(settings.providers[provider].models, model);
}

export function resolveProfile(dir: string, input: Pick<Delegate, 'role' | 'provider' | 'model'>, pinned?: Binding) {
  if (pinned && pinned.source !== 'local')
    throw new Fault('route_unavailable', 'This workflow uses a retired model source. Start a new task with the local role configuration.');
  const settings = readSettings(dir);
  const { providers, default: fallback, roles, role_models: roleModels } = settings;
  const roleProfile = roles[input.role];
  const direct = typeof roleProfile === 'object' ? roleProfile : undefined;
  const override = pinned || input.provider || input.model ? undefined : roleModels[input.role];
  const providerName = pinned?.provider ?? input.provider;
  const requestedModel = pinned?.model ?? input.model;
  const finish = (profile: Connection, selected: Binding, model: string, selectors: Pick<Delegate, 'provider' | 'model'>) => ({
    model, alias: selected.provider, binding: selected, selectors, base_url: profile.base_url,
    endpointMode: profile.endpoint_mode, protocol: profile.protocol, auth: profile.auth,
    stream: profile.stream, idleTimeoutMs: profile.idle_timeout_ms,
    firstTokenTimeoutMs: profile.first_token_timeout_ms, requestTimeoutMs: profile.request_timeout_ms,
    keyEnv: profile.key_env ?? 'local-config', apiKey: keyFor(profile), evidence_worktrees: profile.evidence_worktrees,
    secrets: [...configuredSecrets(dir), keyFor(profile) ?? '']
  });
  if (pinned?.profile === 'direct' || override?.kind === 'direct') {
    const provider = direct?.alias ?? input.role;
    if (!direct || (providerName && providerName !== provider))
      throw new Fault('route_unavailable', 'The direct provider for this role is no longer configured.');
    const model = pinned?.model ?? (override?.kind === 'direct' ? override.model : direct.model);
    const reasoning_effort = pinned ? pinned.reasoning_effort : direct.reasoning_effort;
    return finish(direct, { source: 'local', provider, model, profile: 'direct', reasoning_effort }, model, {});
  }
  if (direct && !pinned?.profile && !override) {
    const provider = direct.alias ?? input.role;
    if ((!providerName || providerName === provider) && (!requestedModel || requestedModel === direct.model)) {
      const selected: Binding = { source: 'local', provider, model: direct.model,
        reasoning_effort: pinned ? pinned.reasoning_effort : direct.reasoning_effort };
      return finish(direct, selected, direct.model, {});
    }
  }
  const preferred = override?.kind === 'catalog' ? override : splitDefault(typeof roleProfile === 'string' ? roleProfile : fallback);
  const model = requestedModel ?? preferred?.model;
  if (!model) throw new Fault('provider_unconfigured', 'Set base_url, api_key and model for this role in local config.json.');
  const candidates = Object.keys(providers).filter(provider => providerHasModel(settings, provider, model));
  let provider = providerName ?? preferred?.provider;
  if (requestedModel && !providerName && (!provider || !candidates.includes(provider))) {
    if (candidates.length > 1) throw new Fault('ambiguous_provider', 'Multiple providers offer this model. Select one from orchestrator://models.');
    if (candidates.length === 1) provider = candidates[0];
  }
  if (!provider || !candidates.includes(provider)) throw new Fault('route_unavailable', 'Choose a configured provider/model from orchestrator://models.');
  const connection = providers[provider];
  const selected: Binding = { source: 'local', provider, model, reasoning_effort: pinned?.reasoning_effort };
  if (pinned?.profile === 'catalog' || override?.kind === 'catalog') selected.profile = 'catalog';
  return finish(connection, selected, connection.models[model], { provider, model });
}

function providersView(settings: Settings) {
  return Object.entries(settings.providers).map(([provider, config]) => ({ provider, models: Object.keys(config.models) }));
}

export function listCatalog(dir: string) {
  const settings = readSettings(dir);
  const roles = Object.fromEntries(Object.entries(settings.roles).map(([r, p]) => [r, typeof p === 'string' ? p : `${p.alias ?? r}/${p.model}`]));
  for (const name of role.options) {
    const selection = settings.role_models[name];
    if (!selection) continue;
    const direct = settings.roles[name];
    if (selection.kind === 'catalog') roles[name] = `${selection.provider}/${selection.model}`;
    else if (typeof direct === 'object') roles[name] = `${direct.alias ?? name}/${selection.model}`;
  }
  const providers = providersView(settings);
  const result = providers.length ? { default: settings.default, roles, providers } : { roles };
  // Scan the serialized view as it also contains user-chosen names in JSON keys.
  guard(JSON.stringify(result), 'catalog', configuredSecrets(dir));
  return result;
}

function revisionOf(raw: string) {
  return createHmac('sha256', revisionKey).update(raw).digest('hex');
}

function readSettingsFile(dir: string) {
  try { return readFileSync(join(dir, 'config.json'), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '{}';
    throw error;
  }
}

function readModelSettings(dir: string) {
  try {
    const raw = readSettingsFile(dir);
    const config = parseConfig(raw);
    return { config, settings: parseSettings(config), revision: revisionOf(raw) };
  } catch { throw new Fault('provider_unconfigured', '请检查 AI Orchestrator 的本机 config.json。'); }
}

function modelSettingsView(settings: Settings, revision: string) {
  return { revision, providers: providersView(settings), roles: role.options.map(name => {
    const profile = settings.roles[name];
    const direct = typeof profile === 'object' ? { provider: profile.alias ?? name, model: profile.model } : null;
    const fallback = splitDefault(typeof profile === 'string' ? profile : settings.default);
    const base = direct ?? (fallback && providerHasModel(settings, fallback.provider, fallback.model) ? fallback : null);
    return { role: name, direct, base, selection: settings.role_models[name] ?? null };
  }) };
}

function staleSettings() {
  return new Fault('stale_settings', '设置已在别处更新，请重新读取后再保存。');
}

const routerUpdate = z.strictObject({
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  api_key: apiKey.optional(), clear_api_key: z.boolean().default(false),
  proxy_url: z.union([z.literal(''), proxyUrl]).optional()
});

function routerSettings(config: Record<string, unknown>): RouterConfig {
  const parsed = routerConfig.safeParse(config.router ?? {});
  if (!parsed.success) throw new Fault('router_unconfigured', 'Check the local Router settings.');
  return parsed.data;
}

export function listRouterSettings(dir: string) {
  const { config, revision } = readModelSettings(dir);
  const router = routerSettings(config);
  const envKey = process.env[router.key_env]?.trim();
  return {
    revision, provider: router.provider, model: router.model, key_env: router.key_env,
    has_api_key: Boolean(router.api_key || envKey),
    key_source: router.api_key ? 'local' : envKey ? 'environment' : 'missing',
    proxy_url: router.proxy_url ?? ''
  };
}

export function saveRouterSettings(dir: string, body: unknown) {
  const input = routerUpdate.parse(body);
  guard({ proxy_url: input.proxy_url }, 'router.settings', [...configuredSecrets(dir), input.api_key ?? '']);
  const { config, revision } = readModelSettings(dir);
  if (input.revision !== revision) throw staleSettings();
  const router = routerSettings(config);
  const nextRouter: RouterConfig = { ...router };
  if (input.clear_api_key) delete nextRouter.api_key;
  else if (input.api_key) nextRouter.api_key = input.api_key;
  if (input.proxy_url !== undefined) {
    if (input.proxy_url) nextRouter.proxy_url = input.proxy_url;
    else delete nextRouter.proxy_url;
  }
  if (JSON.stringify(config.router ?? {}) !== JSON.stringify(nextRouter)) {
    writeSettings(dir, { ...config, router: nextRouter }, revision);
  }
  return listRouterSettings(dir);
}

function writeSettings(dir: string, config: Record<string, unknown>, revision: string) {
  const path = join(dir, 'config.json');
  const temp = `${path}.${randomUUID()}.tmp`;
  const next = JSON.stringify(config, null, 2) + '\n';
  writeFileSync(temp, next, { flag: 'wx', mode: 0o600 });
  try {
    if (revisionOf(readSettingsFile(dir)) !== revision) throw staleSettings();
    renameSync(temp, path);
  } finally {
    try { unlinkSync(temp); } catch { /* The temporary file may already have been renamed. */ }
  }
  return revisionOf(next);
}

export function listRoleModels(dir: string) {
  const { settings, revision } = readModelSettings(dir);
  return modelSettingsView(settings, revision);
}

export function saveRoleModels(dir: string, body: unknown) {
  const input = roleModelUpdate.parse(body);
  guard(input.roles, 'roles', configuredSecrets(dir));
  const { config, settings, revision } = readModelSettings(dir);
  if (input.revision !== revision) throw staleSettings();

  const nextSelections = { ...settings.role_models };
  for (const name of role.options) {
    const selection = input.roles[name];
    if (selection === undefined) continue;
    if (selection === null) { delete nextSelections[name]; continue; }
    if (selection.kind === 'direct') {
      if (typeof settings.roles[name] !== 'object')
        throw new Fault('invalid_role_model', '此角色没有可用的直连配置。');
    } else if (!providerHasModel(settings, selection.provider, selection.model)) {
      throw new Fault('invalid_role_model', '请选择已配置的供应商和模型。');
    }
    nextSelections[name] = selection;
  }
  if (JSON.stringify(nextSelections) === JSON.stringify(settings.role_models)) return modelSettingsView(settings, revision);
  const nextRevision = writeSettings(dir, { ...config, role_models: nextSelections }, revision);
  return modelSettingsView({ ...settings, role_models: nextSelections }, nextRevision);
}

const providerUpdate = z.strictObject({
  revision: z.string().regex(/^[0-9a-f]{64}$/), id: providerName,
  provider: z.strictObject({
    label: name, base_url: z.string().trim().min(1).max(2048), protocol: z.enum(protocols),
    auth: z.enum(authModes).default('auto'), endpoint_mode: z.enum(endpointModes).default('base'),
    api_key: z.string().trim().min(6).max(4096).regex(/^[\x21-\x7e]+$/).optional(), key_env: envName.max(120).optional(),
    evidence_worktrees: z.array(z.string().trim().min(1).max(2048)).max(50).optional(),
    stream: streamMode.optional(), idle_timeout_ms: idleTimeout.optional(),
    first_token_timeout_ms: firstTokenTimeout.optional(), request_timeout_ms: requestTimeout.optional(),
    models: z.array(z.strictObject({ alias: name, id: z.string().trim().min(1).max(200) })).min(1).max(50)
  })
});

const providerDelete = z.strictObject({ revision: z.string().regex(/^[0-9a-f]{64}$/) });

function providerSettingsView(settings: Settings, revision: string) {
  return { revision, providers: Object.entries(settings.providers).map(([id, provider]) => ({
    id, label: provider.label ?? id, base_url: provider.base_url, protocol: provider.protocol, auth: provider.auth,
    endpoint_mode: provider.endpoint_mode, has_api_key: Boolean(provider.api_key), key_env: provider.key_env ?? null,
    evidence_worktrees: provider.evidence_worktrees,
    stream: provider.stream, idle_timeout_ms: provider.idle_timeout_ms,
    first_token_timeout_ms: provider.first_token_timeout_ms ?? Math.max(provider.idle_timeout_ms, 90_000),
    request_timeout_ms: provider.request_timeout_ms,
    models: Object.entries(provider.models).map(([alias, id]) => ({ alias, id }))
  })) };
}

export function storedProbeKey(dir: string, id: string, revision: string, url: URL, protocol: Connection['protocol'], mode: Connection['endpoint_mode'], auth: Connection['auth']) {
  const snapshot = readModelSettings(dir);
  if (snapshot.revision !== revision) throw staleSettings();
  const { providers } = snapshot.settings;
  if (!Object.hasOwn(providers, id)) throw new Fault('missing_key', '请填写供应商凭据。');
  const supplier = providers[id];
  if (validateEndpoint(supplier.base_url).href !== url.href || supplier.protocol !== protocol || supplier.endpoint_mode !== mode || supplier.auth !== auth)
    throw new Fault('key_required', '连接参数已修改，请重新填写 API Key 或选择密钥环境变量。');
  return keyFor(supplier);
}

export function listProviders(dir: string) {
  const { settings, revision } = readModelSettings(dir);
  return providerSettingsView(settings, revision);
}

export function saveProvider(dir: string, body: unknown) {
  const input = providerUpdate.parse(body);
  const { config, settings, revision } = readModelSettings(dir);
  if (input.revision !== revision) throw staleSettings();
  const { api_key, key_env, evidence_worktrees, models, stream, idle_timeout_ms, first_token_timeout_ms, request_timeout_ms, ...fields } = input.provider;
  const previous = Object.hasOwn(settings.providers, input.id) ? settings.providers[input.id] : undefined;
  const modelMap = Object.fromEntries(models.map(({ alias, id }) => [alias, id]));
  if (Object.keys(modelMap).length !== models.length) throw new Fault('duplicate_model', '同一供应商内的模型别名不能重复。');
  if (['__proto__', 'constructor', 'prototype'].includes(input.id)) throw new Fault('invalid_provider', '请选择其他供应商标识。');
  const base = validateEndpoint(fields.base_url).href;
  // Re-entering the key confirms it can be sent to the changed endpoint.
  const useKey = fields.auth !== 'none' && !key_env;
  if (useKey && previous?.api_key && !api_key && validateEndpoint(previous.base_url).href !== base)
    throw new Fault('key_required', '请求地址已修改，请重新填写 API Key。');
  const literal = useKey ? api_key ?? previous?.api_key : undefined;
  if (fields.auth !== 'none' && !literal && !key_env) throw new Fault('key_required', '请填写 API Key 或环境变量名，或选择无需认证。');
  guard([input.id, Object.values(fields), evidence_worktrees ?? [], modelMap, Object.keys(modelMap)], 'provider', [...configuredSecrets(dir), literal ?? '', key_env ? process.env[key_env] ?? '' : '']);
  const references = [settings.default, ...Object.values(settings.roles).filter(ref => typeof ref === 'string')]
    .flatMap(ref => splitDefault(ref) ?? []);
  references.push(...Object.values(settings.role_models).filter(ref => ref.kind === 'catalog'));
  for (const { provider, model } of references) {
    if (provider === input.id && previous && Object.hasOwn(previous.models, model) && !Object.hasOwn(modelMap, model))
      throw new Fault('model_in_use', '模型已被角色或默认配置使用，请先更换绑定。');
  }
  const next = { ...fields, stream: stream ?? previous?.stream, idle_timeout_ms: idle_timeout_ms ?? previous?.idle_timeout_ms,
    first_token_timeout_ms: first_token_timeout_ms ?? previous?.first_token_timeout_ms,
    request_timeout_ms: request_timeout_ms ?? previous?.request_timeout_ms, api_key: literal, key_env: fields.auth === 'none' ? undefined : key_env,
    ...(evidence_worktrees !== undefined ? { evidence_worktrees }
      : previous && Object.hasOwn((config.providers as object), input.id)
        ? { evidence_worktrees: previous.evidence_worktrees } : {}), models: modelMap };
  const updated = { ...config, providers: { ...(config.providers as Record<string, unknown> | undefined), [input.id]: next } };
  const result = parseSettings(updated);
  return providerSettingsView(result, writeSettings(dir, updated, revision));
}

export function deleteProvider(dir: string, id: string, body: unknown) {
  const input = providerDelete.parse(body);
  if (['__proto__', 'constructor', 'prototype'].includes(id)) throw new Fault('invalid_provider', '请选择其他供应商标识。');
  const { config, settings, revision } = readModelSettings(dir);
  if (input.revision !== revision) throw staleSettings();
  if (!Object.hasOwn(settings.providers, id)) throw new Fault('not_found', '找不到该供应商。');
  const references = [settings.default, ...Object.values(settings.roles).filter(ref => typeof ref === 'string')]
    .flatMap(ref => splitDefault(ref) ?? []);
  references.push(...Object.values(settings.role_models).filter(ref => ref.kind === 'catalog'));
  if (references.some(ref => ref.provider === id))
    throw new Fault('provider_in_use', '供应商已被角色或默认配置使用，请先更换绑定。');
  const nextProviders = { ...(config.providers as Record<string, unknown> | undefined) };
  delete nextProviders[id];
  const updated = { ...config, providers: nextProviders };
  const result = parseSettings(updated);
  return providerSettingsView(result, writeSettings(dir, updated, revision));
}
