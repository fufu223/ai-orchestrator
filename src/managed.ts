import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { type Binding, roleMap } from './contract.js';
import { guard, Fault } from './protection.js';

const projectSchema = z.strictObject({ roles: roleMap });
export const roleFile = '.ai-orchestrator.roles.json';
export function projectRoles(root: string) {
  try { return projectSchema.parse(JSON.parse(readFileSync(join(root, roleFile), 'utf8'))).roles; }
  catch { throw new Fault('project_roles_missing', `Configure project roles with the roles CLI or ${roleFile}.`); }
}

const entry = z.object({ id: z.string(), name: z.string(), baseUrl: z.string(), wireApi: z.string(), authScheme: z.string(),
  modelCatalog: z.array(z.string()).default([]), apiKeys: z.array(z.object({ apiKey: z.string(), modelCatalog: z.array(z.string()).default([]) })) });
const compatible = z.object({ npm: z.literal('@ai-sdk/openai-compatible'), options: z.object({ baseURL: z.url(), apiKey: z.string() }), models: z.record(z.string(),z.unknown()) });
const dshGo = z.object({
  api: z.literal('openai-completions').optional(), baseURL: z.url().optional(), apiKeyEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).optional(),
  options: z.object({ baseURL: z.union([z.url(),z.literal('')]).nullish(), apiKey: z.string().optional(), headers: z.object({}).strict().optional() }),
  models: z.record(z.string(), z.unknown())
});
const goFlash = 'deepseek-v4.1-flash';
// The Go catalog declares this base for Flash's chat-completions API. Other Go models can use different protocols.
const goFlashChatBase = 'https://opencode.ai/inference/go/openai/v1';
type Managed = { provider: string; source: Binding['source']; name: string; models: string[]; baseURL: string;
  auth: 'x-api-key' | 'bearer'; keyFor: (model: string) => string | undefined };

function entries(source: Binding['source']): Managed[] {
  const userDir = process.env.AI_ORCHESTRATOR_MANAGER_HOME || homedir();
  if (source === 'cockpit') {
    const path = join(userDir, '.cockpit_tools', 'codex_model_providers.json');
    if (!existsSync(path)) return [];
    const json: unknown[] = JSON.parse(readFileSync(path,'utf8'));
    return json.flatMap(item => {
      const parsed = entry.safeParse(item);
      if (!parsed.success) return [];
      const p = parsed.data;
      if (p.wireApi !== 'chat_completions' || !['bearer','x-api-key'].includes(p.authScheme)) return [];
      return [{ provider: p.id, source, name: p.name, models: p.modelCatalog, baseURL: p.baseUrl,
        auth: p.authScheme as Managed['auth'], keyFor: (model: string) => p.apiKeys.find(k => k.apiKey && (!k.modelCatalog.length || k.modelCatalog.includes(model)))?.apiKey }];
    });
  }
  const path = join(userDir, '.cc-switch', 'cc-switch.db');
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (source === 'cc-switch-dsh') {
      const row = db.prepare("SELECT id,name,settings_config FROM providers WHERE app_type='dsh' AND id='opencode-go'").get();
      if (!row) return [];
      const parsed = dshGo.safeParse(JSON.parse(String(row.settings_config)));
      if (!parsed.success || !Object.hasOwn(parsed.data.models, goFlash)) return [];
      const p = parsed.data;
      return [{ source, provider: String(row.id), name: String(row.name), models: [goFlash], auth: 'bearer',
        baseURL: p.options.baseURL || p.baseURL || goFlashChatBase,
        keyFor: () => p.options.apiKey || (p.apiKeyEnv ? process.env[p.apiKeyEnv] : undefined) }];
    }
    return db.prepare("SELECT id,name,settings_config FROM providers WHERE app_type='opencode'").all().flatMap(row => {
      const parsed = compatible.safeParse(JSON.parse(String(row.settings_config)));
      if (!parsed.success) return [];
      const p = parsed.data;
      return [{ source, provider: String(row.id), name: String(row.name), models: Object.keys(p.models),
        baseURL: p.options.baseURL, auth: 'bearer', keyFor: () => p.options.apiKey }];
    });
  } finally { db.close(); }
}

export function managedCatalog() {
  return (['cockpit','cc-switch','cc-switch-dsh'] as const).flatMap(s => entries(s).map(({source,provider,name,models}) => {
    const item = { source, provider, name, models }; guard(item, 'catalog'); return item;
  }));
}

export function managedProfile(binding: Binding) {
  const matches = entries(binding.source).filter(p => p.provider === binding.provider && p.models.includes(binding.model));
  if (matches.length !== 1) throw new Fault('route_unavailable', 'Select a unique configured provider and model from the manager catalog.');
  const p = matches[0];
  const key = p.keyFor(binding.model);
  if (!key || /^\{(?:env|file):/i.test(key)) throw new Fault('missing_key', 'Check this model credential in its manager.');
  const url = new URL(p.baseURL);
  if (url.pathname === '/') url.pathname = '/v1';
  return { alias: `${binding.source}:${binding.provider}`, model: binding.model, base_url: url.href, key_env: `manager:${p.auth}`,
    evidence_worktrees: [] as string[], secrets: [key], selectors: { provider: binding.provider, model: binding.model }, apiKey: key, auth: p.auth };
}
