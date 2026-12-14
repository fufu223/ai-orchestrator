import { createParser } from 'eventsource-parser';
import OpenAI from 'openai';
import type { Binding, Delegate } from './contract.js';
import { samePath } from './path-match.js';
import { Fault, guard } from './protection.js';
import { resolveProfile } from './catalog.js';
import { directFetch } from './transport.js';
import { gatewayHeaders, modelEndpoint, providerAuth, providerHeaders, validateEndpoint, type Protocol } from './model-endpoint.js';

export const maxModelContent = 200_000;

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

function streamRequest(protocol: Protocol, body: Record<string, unknown>) {
  switch (protocol) {
    case 'openai_chat': return { ...body, stream: true, stream_options: { include_usage: true } };
    case 'openai_responses': return { ...body, stream: true };
    case 'anthropic_messages': return { ...body, stream: true };
    case 'gemini': return body;
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { finished = true; break; }
      size += value.byteLength;
      if (size > maxBytes) throw new Fault('unusable_response', 'Model response exceeds the maximum allowed size.');
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function readStream(response: Response, protocol: Protocol, progress: () => void) {
  if (!response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    void response.body?.cancel().catch(() => {});
    throw new Fault('stream_unsupported', 'The provider did not return a server-sent event stream.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let content = '';
  let usage: unknown;
  let inputTokens: number | undefined;
  let finish: string | undefined;
  let terminal = false;

  function finishWith(reason: string, allowed: string[]) {
    if (!allowed.includes(reason)) throw new Fault('stream_incomplete', 'The model stopped without completing the requested text.');
    finish = reason;
  }

  const parser = createParser({ maxBufferSize: 1_000_000, onEvent(event) {
    if (terminal) return;
    if (protocol === 'openai_chat' && event.data === '[DONE]') { terminal = true; return; }
    if (!event.data && !event.event) return;
    let value: any;
    try { value = JSON.parse(event.data); }
    catch { throw new Fault('stream_invalid', 'The model stream contained invalid event data.'); }
    if (event.event === 'error' || value?.type === 'error' || value?.error)
      throw new Fault('stream_upstream', 'The provider returned an error during streaming.');
    let text: unknown;
    let thinking: unknown;
    switch (protocol) {
      case 'openai_chat': {
        const choice = value?.choices?.[0];
        text = choice?.delta?.content;
        thinking = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
        usage = value?.usage ?? usage;
        if (choice?.finish_reason) finishWith(choice.finish_reason, ['stop']);
        break;
      }
      case 'openai_responses':
        if (value?.type === 'response.output_text.delta') text = value.delta;
        if (['response.reasoning_summary_text.delta', 'response.reasoning_text.delta'].includes(value?.type)) thinking = value.delta;
        if (['response.failed', 'response.incomplete'].includes(value?.type))
          throw new Fault('stream_incomplete', 'The provider reported an unsuccessful or incomplete response.');
        if (value?.type === 'response.completed') {
          const reply = unpackReply(protocol, value.response);
          content = reply.content || content;
          usage = reply.usage;
          terminal = true;
        }
        break;
      case 'anthropic_messages':
        if (value?.type === 'content_block_start') {
          if (value.content_block?.type === 'text') text = value.content_block.text;
          if (value.content_block?.type === 'thinking') thinking = value.content_block.thinking;
        }
        if (value?.type === 'content_block_delta') {
          if (value.delta?.type === 'text_delta') text = value.delta.text;
          if (value.delta?.type === 'thinking_delta') thinking = value.delta.thinking;
        }
        if (value?.type === 'message_start') inputTokens = value.message?.usage?.input_tokens;
        if (value?.type === 'message_delta') {
          const prompt = value.usage?.input_tokens ?? inputTokens;
          const completion = value.usage?.output_tokens;
          if (Number.isSafeInteger(prompt) && Number.isSafeInteger(completion))
            usage = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
          if (value.delta?.stop_reason) finishWith(value.delta.stop_reason, ['end_turn', 'stop_sequence']);
        }
        if (value?.type === 'message_stop') terminal = true;
        break;
      case 'gemini': {
        const candidate = value?.candidates?.[0];
        const parts: unknown = candidate?.content?.parts;
        text = replyText(parts);
        thinking = Array.isArray(parts) ? parts.find(part => part?.thought === true && typeof part.text === 'string')?.text : undefined;
        usage = unpackReply(protocol, value).usage ?? usage;
        if (candidate?.finishReason) finishWith(candidate.finishReason, ['STOP']);
        break;
      }
    }
    if (typeof text === 'string') content += text;
    if (content.length > maxModelContent) throw new Fault('unusable_response', 'Model response exceeds the maximum text size.');
    if ((typeof text === 'string' && text.length) || (typeof thinking === 'string' && thinking.length)) progress();
  }, onError(error) {
    if (error.type === 'max-buffer-size-exceeded') throw new Fault('stream_invalid', 'A model stream event exceeded the size limit.');
  } });

  let finished = false;
  try {
    while (!terminal) {
      const { done, value } = await reader.read();
      if (done) { finished = true; parser.feed(decoder.decode()); break; }
      parser.feed(decoder.decode(value, { stream: true }));
    }
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault('stream_interrupted', 'The model stream was interrupted.');
  } finally {
    if (!finished && !terminal) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const complete = protocol === 'gemini' ? Boolean(finish) : terminal && (protocol === 'openai_responses' || Boolean(finish));
  if (!complete || !content.trim()) throw new Fault('stream_incomplete', 'The model stream ended without a complete usable answer.');
  return { content, usage };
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
  if (!profile.evidence_worktrees.some(v => samePath(v, root)))
    throw new Fault('evidence_denied', 'Allow this worktree for this role in config.json before sending source evidence.', 'input.evidence');
}

export function selectProvider(dir: string, input: Delegate, root: string, binding?: Binding, originalStream?: boolean) {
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
  const request = requestBody(p.protocol, p.model, messages, p.binding.reasoning_effort);
  const stream = originalStream ?? p.stream;
  const body = stream ? streamRequest(p.protocol, request) : request;
  guard(body, 'outbound', secrets);
  const baseURL = url.href.replace(/\/+$/, '');
  const headers = gatewayHeaders(url, input.task_id);
  const auth = providerAuth(p.protocol, p.auth);
  const legacy = p.protocol === 'openai_chat' && p.endpointMode === 'base' && auth === 'bearer';
  const endpoint = modelEndpoint(url, p.protocol, p.endpointMode, p.model, stream);
  return { alias: p.alias, model: p.model, selectors: p.selectors, baseURL, keyEnv: p.keyEnv, body, secrets, stream,
    transport: legacy && !stream ? [] : [p.protocol, endpoint, auth],
    client(onProgress: (at: number) => void = () => {}) {
      if (!key && auth !== 'none') throw new Fault('missing_key', 'Fill in the API key for this provider in local config.json.');
      const sdk = legacy && !stream ? new OpenAI({ baseURL, apiKey: key!, adminAPIKey: null, organization: null, project: null,
        defaultHeaders: headers, maxRetries: 0, timeout: p.requestTimeoutMs, logLevel: 'off', fetch: directFetch,
        fetchOptions: { redirect: 'error' } }) : undefined;
      Object.assign(headers, providerHeaders(p.protocol, auth, key));
      return async () => {
        const controller = new AbortController();
        let hasProgress = false;
        const idleWait = p.idleTimeoutMs;
        const firstWait = p.firstTokenTimeoutMs ?? (idleWait < 45_000 ? idleWait : Math.max(idleWait, 90_000));
        let timer = setTimeout(() => controller.abort(), stream ? firstWait : p.requestTimeoutMs);
        timer.unref();
        try {
          if (sdk) return unpackReply(p.protocol, await sdk.chat.completions.create(body as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
            { signal: controller.signal }));
          const response = await directFetch(endpoint, { method: 'POST', redirect: 'error', signal: controller.signal,
            headers: { ...headers, 'content-type': 'application/json', accept: stream ? 'text/event-stream' : 'application/json' }, body: JSON.stringify(body) });
          if (!response.ok) {
            const snippet = await readBoundedText(response, 8_192).catch(() => '');
            throw Object.assign(new Error(snippet.trim() || 'Model provider returned an HTTP error.'), { status: response.status, headers: response.headers });
          }
          if (!stream) {
            const text = await readBoundedText(response, 4 * 1024 * 1024);
            try { return unpackReply(p.protocol, JSON.parse(text)); }
            catch { throw new Fault('unusable_response', 'Provider did not return valid JSON.'); }
          }
          return await readStream(response, p.protocol, () => {
            if (!hasProgress) {
              hasProgress = true;
              if (idleWait !== firstWait) {
                clearTimeout(timer);
                timer = setTimeout(() => controller.abort(), idleWait);
                timer.unref();
              } else {
                timer.refresh();
              }
            } else {
              timer.refresh();
            }
            onProgress(Date.now());
          });
        } catch (error) {
          if (controller.signal.aborted || error instanceof OpenAI.APIConnectionTimeoutError) {
            const wait = !stream ? p.requestTimeoutMs : hasProgress ? idleWait : firstWait;
            const code = !stream ? 'request_timeout' : hasProgress ? 'idle_timeout' : 'waiting_first_response';
            throw new Fault(code, `The model did not deliver ${hasProgress ? 'further progress' : 'a usable response'} within ${wait} ms.`);
          }
          throw error;
        } finally {
          clearTimeout(timer);
        }
      };
    }
  };
}
