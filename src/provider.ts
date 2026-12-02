import { normalize } from 'node:path';
import OpenAI from 'openai';
import type { Binding, Delegate } from './contract.js';
import { Fault, guard } from './protection.js';
import { resolveProfile } from './catalog.js';

const instructions = {
  review: 'Independently review the facts. Identify uncertainties and propose verification steps.',
  analysis: 'Analyze the question using the supplied facts. Clearly label hypotheses.',
  development: 'Propose the requested implementation or patch. The local developer applies and verifies it.',
  testing: 'Derive local test cases and expected results from the requirements. Clearly separate recommendations from observed results.',
  documentation: 'Document verified facts and reproducible verification steps. Label pending checks.'
};

export function selectProvider(dir: string, input: Delegate, root: string, binding?: Binding) {
  const p = resolveProfile(dir, input, binding);
  const key = p.apiKey;
  const secrets = p.secrets;
  guard(input, 'input', secrets);
  guard(p.selectors, 'selectors', secrets);
  guard([p.model, p.alias, p.base_url], 'profile', secrets);
  const url = validateEndpoint(p.base_url);
  const comparable = (v: string) => process.platform === 'win32' ? normalize(v).toLowerCase() : normalize(v);
  if (input.evidence.length && !p.evidence_worktrees.some(v => comparable(v) === comparable(root)))
    throw new Fault('evidence_denied', 'Send a factual summary or allow this worktree for this role in config.json.', 'input.evidence');
  const { goal, question, facts, constraints, evidence } = input;
  const effort = p.binding.reasoning_effort;
  const body = { model: p.model, ...(effort ? { reasoning_effort: effort } : {}), messages: [
    { role: 'system' as const, content: instructions[input.role] },
    { role: 'user' as const, content: JSON.stringify({ goal, constraints, facts, question, ...(evidence.length ? { evidence } : {}) }) }
  ] };
  guard(body, 'outbound', secrets);
  const baseURL = url.href.replace(/\/+$/, '');
  const goChat = url.origin === 'https://opencode.ai' && /^\/(inference|zen)\/go\//.test(url.pathname);
  return { alias: p.alias, model: p.model, selectors: p.selectors, baseURL, keyEnv: p.keyEnv, body, secrets,
    client() {
      if (!key) throw new Fault('missing_key', 'Fill in api_key for this role in local config.json.');
      return new OpenAI({ baseURL, apiKey: key, adminAPIKey: null, organization: null, project: null,
        defaultHeaders: {
          ...(goChat ? { 'User-Agent': 'ai-orchestrator/1.0.0', 'x-opencode-session': input.task_id } : {})
        },
        maxRetries: 0, timeout: 45000, logLevel: 'off',
        fetchOptions: { redirect: 'error' } });
    }
  };
}

export function validateEndpoint(value: string) {
  const url = new URL(value);
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Fault('invalid_endpoint', 'Use an HTTPS endpoint or HTTP loopback endpoint without credentials, query or fragment.');
  return url;
}
