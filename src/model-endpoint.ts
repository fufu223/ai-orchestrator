import { randomUUID } from 'node:crypto';
import { Fault } from './protection.js';

export const protocols = ['openai_chat', 'openai_responses', 'anthropic_messages', 'gemini'] as const;
export const authModes = ['auto', 'bearer', 'api_key', 'none'] as const;
export const endpointModes = ['base', 'full'] as const;
export type Protocol = typeof protocols[number];
export type AuthMode = typeof authModes[number];
export type EndpointMode = typeof endpointModes[number];

export function validateEndpoint(value: string) {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Fault('invalid_endpoint', '请输入有效的 Base URL。'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Fault('invalid_endpoint', 'Use an HTTPS endpoint or HTTP loopback endpoint without credentials, query or fragment.');
  return url;
}

export function providerAuth(protocol: Protocol, mode: AuthMode) {
  return mode !== 'auto' ? mode : protocol === 'anthropic_messages' || protocol === 'gemini' ? 'api_key' : 'bearer';
}

export function providerHeaders(protocol: Protocol, auth: Exclude<AuthMode, 'auto'>, key?: string) {
  const headers: Record<string, string> = {};
  if (auth === 'bearer') headers.Authorization = `Bearer ${key}`;
  if (auth === 'api_key') headers[protocol === 'gemini' ? 'x-goog-api-key' : 'x-api-key'] = key!;
  if (protocol === 'anthropic_messages') headers['anthropic-version'] = '2023-06-01';
  return headers;
}

/** Gateway headers the OpenCode Go endpoints need to route a request; empty for every other provider. */
export function gatewayHeaders(url: URL, session?: string) {
  const headers: Record<string, string> = {};
  if (url.origin === 'https://opencode.ai' && /^\/(inference|zen)\/go\//.test(url.pathname)) {
    headers['User-Agent'] = 'ai-orchestrator/1.0.0';
    headers['x-opencode-session'] = session?.trim() || randomUUID();
  }
  return headers;
}

export function modelEndpoint(base: URL, protocol: Protocol, mode: EndpointMode, model: string, stream = false) {
  const endpoint = new URL(base);
  if (mode === 'full') {
    if (protocol === 'gemini') endpoint.pathname = endpoint.pathname.replace(/%7Bmodel%7D/gi, encodeURIComponent(model));
    if (protocol === 'gemini' && stream) endpoint.pathname = endpoint.pathname.replace(/:generateContent$/, ':streamGenerateContent');
    if (protocol === 'gemini' && stream) endpoint.searchParams.set('alt', 'sse');
    return endpoint.href;
  }
  const suffix = {
    openai_chat: '/chat/completions', openai_responses: '/responses', anthropic_messages: '/messages',
    gemini: `/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent' : 'generateContent'}`
  }[protocol];
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + suffix;
  if (protocol === 'gemini' && stream) endpoint.searchParams.set('alt', 'sse');
  return endpoint.href;
}
