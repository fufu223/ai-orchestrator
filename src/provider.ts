import { normalize } from 'node:path';
import OpenAI from 'openai';
import type { Binding, Delegate } from './contract.js';
import { Fault, guard } from './protection.js';
import { resolveProfile } from './catalog.js';
import { directFetch } from './transport.js';
import { modelEndpoint, providerAuth, providerHeaders, validateEndpoint, type Protocol } from './model-endpoint.js';

const instructions = {
  review: 'Independently review the facts. Identify uncertainties and propose verification steps.',
  analysis: 'Analyze the question using the supplied facts. Clearly label hypotheses.',
  development: 'Propose the requested implementation or patch. The local developer applies and verifies it.',
  testing: 'Derive local test cases and expected results from the requirements. Clearly separate recommendations from observed results.',
  documentation: 'Document verified facts and reproducible verification steps. Label pending checks.'
};

type Message = { role: 'system' | 'user'; content: string };

export function requestBody(protocol: Protocol, model: string, messages: Message[], effort?: string) {
  const [system, user] = messages;
  switch (protocol) {
    case 'openai_responses':
      return { model, instructions: system.content, input: user.content,
        ...(effort ? { reasoning: { effort: effort === 'max' ? 'high' : effort } } : {}), store: false };
    case 'anthropic_messages':
      return { model, system: system.content, messages: [user], max_tokens: 8192 };
    case 'gemini':
      return { systemInstruction: { parts: [{ text: system.content }] }, contents: [{ role: 'user', parts: [{ text: user.content }] }] };
    case 'openai_chat':
      return { model, ...(effort ? { reasoning_effort: effort } : {}), messages };
  }
}

function replyText(parts: unknown, field = 'text', type?: string) {
  if (!Array.isArray(parts)) return '';
  return parts.filter(part => part && (!type || part.type === type) && part.thought !== true && typeof part[field] === 'string')
    .map(part => part[field]).join('');
}

export function unpackReply(protocol: Protocol, reply: any) {
  switch (protocol) {
    case 'openai_responses': {
      const output: { type?: string; content?: unknown }[] = Array.isArray(reply?.output) ? reply.output : [];
      const content = output.filter(item => item?.type === 'message')
        .map(item => replyText(item.content, 'text', 'output_text')).join('');
      const usage = reply?.usage;
      return { content, usage: usage && { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens, total_tokens: usage.total_tokens } };
    }
    case 'anthropic_messages': {
      const usage = reply?.usage;
      return { content: replyText(reply?.content, 'text', 'text'), usage: usage && { prompt_tokens: usage.input_tokens,
        completion_tokens: usage.output_tokens, total_tokens: usage.input_tokens + usage.output_tokens } };
    }
    case 'gemini': {
      const usage = reply?.usageMetadata;
      return { content: replyText(reply?.candidates?.[0]?.content?.parts), usage: usage && {
        prompt_tokens: usage.promptTokenCount, completion_tokens: usage.candidatesTokenCount, total_tokens: usage.totalTokenCount } };
    }
    case 'openai_chat':
      return { content: reply?.choices?.[0]?.message?.content, usage: reply?.usage };
  }
}

export { validateEndpoint };

export function requireEvidenceAccess(dir: string, input: Pick<Delegate, 'role' | 'model' | 'provider'>, root: string, binding?: Binding) {
  const profile = resolveProfile(dir, input, binding);
  const comparable = (v: string) => process.platform === 'win32' ? normalize(v).toLowerCase() : normalize(v);
  if (!profile.evidence_worktrees.some(v => comparable(v) === comparable(root)))
    throw new Fault('evidence_denied', 'Allow this worktree for this role in config.json before sending source evidence.', 'input.evidence');
}

export function selectProvider(dir: string, input: Delegate, root: string, binding?: Binding) {
  const p = resolveProfile(dir, input, binding);
  const key = p.apiKey;
  const secrets = p.secrets;
  guard(input, 'input', secrets);
  guard(p.selectors, 'selectors', secrets);
  guard([p.model, p.alias, p.base_url], 'profile', secrets);
  const url = validateEndpoint(p.base_url);
  if (input.evidence.length) requireEvidenceAccess(dir, input, root, binding);
  const { goal, question, facts, constraints, evidence } = input;
  const messages: Message[] = [{ role: 'system', content: instructions[input.role] },
    { role: 'user', content: JSON.stringify({ goal, constraints, facts, question, ...(evidence.length ? { evidence } : {}) }) }];
  const body = requestBody(p.protocol, p.model, messages, p.binding.reasoning_effort);
  guard(body, 'outbound', secrets);
  const baseURL = url.href.replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (url.origin === 'https://opencode.ai' && /^\/(inference|zen)\/go\//.test(url.pathname)) {
    headers['User-Agent'] = 'ai-orchestrator/1.0.0';
    headers['x-opencode-session'] = input.task_id;
  }
  const auth = providerAuth(p.protocol, p.auth);
  const legacy = p.protocol === 'openai_chat' && p.endpointMode === 'base' && auth === 'bearer';
  const endpoint = modelEndpoint(url, p.protocol, p.endpointMode, p.model);
  return { alias: p.alias, model: p.model, selectors: p.selectors, baseURL, keyEnv: p.keyEnv, body, secrets,
    transport: legacy ? [] : [p.protocol, endpoint, auth],
    client() {
      if (!key && auth !== 'none') throw new Fault('missing_key', 'Fill in the API key for this provider in local config.json.');
      if (legacy) {
        const client = new OpenAI({ baseURL, apiKey: key!, adminAPIKey: null, organization: null, project: null,
          defaultHeaders: headers, maxRetries: 0, timeout: 45000, logLevel: 'off', fetch: directFetch, fetchOptions: { redirect: 'error' } });
        return async () => unpackReply(p.protocol, await client.chat.completions.create(body as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming));
      }
      Object.assign(headers, providerHeaders(p.protocol, auth, key));
      return async () => {
        const response = await directFetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
          headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw Object.assign(new Error('Model provider returned an HTTP error.'), { status: response.status, headers: response.headers });
        }
        return unpackReply(p.protocol, await response.json());
      };
    }
  };
}
