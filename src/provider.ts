import { readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { z } from 'zod';
import OpenAI from 'openai';
import type { Delegate } from './contract.js';
import { Fault, guard } from './protection.js';

const profile = z.strictObject({ alias: z.string().regex(/^[\w.-]{1,80}$/), model: z.string().min(1).max(200),
  base_url: z.url(), key_env: z.string().regex(/^[A-Z_][A-Z0-9_]*$/), evidence_worktrees: z.array(z.string()).default([]) });
const config = z.strictObject({ roles: z.partialRecord(z.enum(['analysis','review','documentation']), profile) });
const instructions = {
  review: 'Independently review the facts. Identify uncertainties and propose verification steps.',
  analysis: 'Analyze the question using the supplied facts. Clearly label hypotheses.',
  documentation: 'Document verified facts and reproducible verification steps. Label pending checks.'
};

export function configuredSecrets(dir: string): string[] {
  try {
    const settings = config.parse(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')));
    return Object.values(settings.roles).flatMap(p => process.env[p.key_env] || []);
  } catch { return []; }
}

export function selectProvider(dir: string, input: Delegate, root: string) {
  let settings;
  try { settings = config.parse(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))); }
  catch { throw new Fault('provider_unconfigured', 'Supply a valid local config.json with the requested role.'); }
  const p = settings.roles[input.role];
  if (!p) throw new Fault('provider_unconfigured', 'Configure this role in local config.json.');
  const key = process.env[p.key_env];
  const secrets = key ? [key] : [];
  guard(input, 'input', secrets);
  guard([p.model, p.alias, p.base_url], 'profile', secrets);
  const url = new URL(p.base_url);
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Fault('invalid_endpoint', 'Use an HTTPS endpoint or HTTP loopback endpoint without credentials, query or fragment.');
  const comparable = (v: string) => process.platform === 'win32' ? normalize(v).toLowerCase() : normalize(v);
  if (input.evidence.length && !p.evidence_worktrees.some(v => comparable(v) === comparable(root)))
    throw new Fault('evidence_denied', 'Send a factual summary or allow this worktree for this role in config.json.', 'input.evidence');
  const { goal, question, facts, constraints, evidence } = input;
  const body = { model: p.model, messages: [
    { role: 'system' as const, content: instructions[input.role] },
    { role: 'user' as const, content: JSON.stringify({ goal, constraints, facts, question, ...(evidence.length ? { evidence } : {}) }) }
  ] };
  guard(body, 'outbound', secrets);
  const baseURL = url.href.replace(/\/+$/, '');
  return { alias: p.alias, model: p.model, baseURL, keyEnv: p.key_env, body, secrets,
    client() {
      if (!key) throw new Fault('missing_key', 'Set the key environment variable configured for this role.');
      return new OpenAI({ baseURL, apiKey: key, adminAPIKey: null, organization: null, project: null,
        maxRetries: 0, timeout: 45000, logLevel: 'off',
        fetchOptions: { redirect: 'error' } });
    }
  };
}
