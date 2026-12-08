import { z } from 'zod';
import { configuredSecrets, envName, storedProbeKey } from './catalog.js';
import { Fault, guard, redact } from './protection.js';
import { authModes, endpointModes, gatewayHeaders, modelEndpoint, protocols, providerAuth, providerHeaders, validateEndpoint, type Protocol, type AuthMode, type EndpointMode } from './model-endpoint.js';
import { MODEL_CALL_TIMEOUT_MS, requestBody, unpackReply } from './provider.js';
import { directFetch } from './transport.js';

const probe = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/), saved_id: z.string().trim().min(1).max(160).optional(),
  base_url: z.string().trim().min(1).max(2048), protocol: z.enum(protocols),
  auth: z.enum(authModes).default('auto'), endpoint_mode: z.enum(endpointModes).default('base'),
  api_key: z.string().trim().min(6).max(4096).regex(/^[\x21-\x7e]+$/).optional(), key_env: envName.max(120).optional(),
  model: z.string().trim().min(1).max(200).optional()
});

/** Structured error identifier only: upstream free text could echo credentials or hostile content. */
function upstreamCode(text: string) {
  try {
    const parsed = JSON.parse(text.trim());
    for (const candidate of [parsed?.error?.code, parsed?.error?.type, parsed?.code, parsed?.type]) {
      if (typeof candidate !== 'string' || !/^[A-Za-z0-9._:-]{1,80}$/.test(candidate)) continue;
      if (candidate.toLowerCase() === 'error') continue;
      return candidate;
    }
  } catch { /* not JSON */ }
  return '';
}

/** Read at most a small prefix of an error body: enough to classify, never a memory risk. */
async function errorText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      if (size >= 8_192) { await reader.cancel().catch(() => {}); break; }
    }
  } catch { /* keep whatever arrived before the stream broke */ } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8').slice(0, 8_192);
}

async function jsonReply(response: Response, secrets: string[] = []) {
  if (!response.ok) {
    const upstream = upstreamCode(await errorText(response));
    const code = response.status;
    const hint = code === 400 ? '供应商拒绝了请求，请检查模型名、协议和网关要求的请求头。'
      : code === 401 || code === 403 ? '请检查 API Key、认证方式与模型权限。'
      : code === 404 ? '请检查地址与协议；此服务可能不提供该接口。'
      : code === 429 ? '请求受限或额度不足，请稍后重试。' : '请检查供应商服务状态。';
    const detail = upstream ? `（上游代码：${redact(upstream, secrets)}）` : '';
    throw new Fault('probe_upstream', `供应商返回 HTTP ${code}。${hint}${detail}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Fault('probe_response', '供应商没有返回内容。');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2_000_000) { await reader.cancel(); throw new Fault('probe_response', '供应商返回的数据过大。'); }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as any;
  } catch (error) {
    if (error instanceof Fault) throw error;
    if (error instanceof SyntaxError) throw new Fault('probe_response', '供应商没有返回有效的 JSON，请检查地址和协议。');
    throw error;
  } finally { reader.releaseLock(); }
}

/** Send the same minimal protocol request for a saved role or a provider settings draft. */
export async function probeModelConnection(input: {
  base_url: string; protocol: Protocol; auth: AuthMode; endpoint_mode: EndpointMode; model: string;
  apiKey?: string; reasoning_effort?: string; secrets: string[];
}, send: typeof fetch = directFetch) {
  const url = validateEndpoint(input.base_url);
  const auth = providerAuth(input.protocol, input.auth);
  if (auth !== 'none' && !input.apiKey) throw new Fault('missing_key', '当前进程缺少此模型的密钥。');
  const request: Record<string, unknown> = requestBody(input.protocol, input.model, [
    { role: 'system', content: 'This is a connection check. Reply only OK.' }, { role: 'user', content: 'Reply OK.' }
  ], input.reasoning_effort);
  if (input.protocol === 'anthropic_messages') request.max_tokens = 32;
  if (input.protocol === 'gemini') request.generationConfig = { maxOutputTokens: 32 };
  const signal = AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS);
  const started = Date.now();
  try {
    const reply = await jsonReply(await send(modelEndpoint(url, input.protocol, input.endpoint_mode, input.model), {
      method: 'POST', redirect: 'error', signal,
      headers: { ...providerHeaders(input.protocol, auth, input.apiKey), ...gatewayHeaders(url), accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(request)
    }), input.secrets);
    const result = unpackReply(input.protocol, reply);
    if (typeof result.content !== 'string' || !result.content.trim()) throw new Fault('probe_response', '已收到响应，但没有可用的模型文本。请检查模型与协议。');
    return { ok: true, model: input.model, elapsed_ms: Date.now() - started, reply: redact(result.content, input.secrets).slice(0, 240) };
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault(signal.aborted ? 'probe_timeout' : 'probe_network',
      signal.aborted ? `请求在 ${MODEL_CALL_TIMEOUT_MS / 1000} 秒内未完成。` : '无法连接供应商，请检查地址、网络和服务状态。');
  }
}

export async function probeProvider(dir: string, action: 'models' | 'test', body: unknown) {
  const input = probe.parse(body);
  const url = validateEndpoint(input.base_url);
  const auth = providerAuth(input.protocol, input.auth);
  let key = input.api_key;
  if (auth !== 'none' && !key && input.key_env) key = process.env[input.key_env]?.trim();
  if (auth !== 'none' && !key && !input.key_env && input.saved_id)
    key = storedProbeKey(dir, input.saved_id, input.revision, url, input.protocol, input.endpoint_mode, input.auth);
  if (auth !== 'none' && !key) throw new Fault('missing_key', '请填写 API Key，或确认密钥环境变量存在于 Web 服务环境。');
  const secrets = [...configuredSecrets(dir), key ?? ''];
  guard([input.base_url, input.model], 'probe', secrets);
  const headers = { ...providerHeaders(input.protocol, auth, key), ...gatewayHeaders(url), accept: 'application/json' };
  const signal = AbortSignal.timeout(15000);
  const started = Date.now();
  try {
    if (action === 'test') {
      if (!input.model) throw new Fault('missing_model', '请选择或填写要测试的模型 ID。');
      return await probeModelConnection({ ...input, model: input.model, apiKey: key, secrets });
    }
    const endpoint = new URL(url);
    if (input.endpoint_mode === 'full') {
      const tail = input.protocol === 'gemini' ? /\/models\/[^/]+:generateContent\/?$/ : input.protocol === 'openai_chat'
        ? /\/chat\/completions\/?$/ : input.protocol === 'openai_responses' ? /\/responses\/?$/ : /\/messages\/?$/;
      if (!tail.test(endpoint.pathname)) throw new Fault('catalog_endpoint', '完整端点无法推导模型目录，请临时改用 Base URL 读取模型。');
      endpoint.pathname = endpoint.pathname.replace(tail, '');
    }
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/models';
    const models: { id: string; name: string }[] = [];
    const seen = new Set<string>();
    let truncated = false;
    for (let page = 0; page < 5; page++) {
      const reply = await jsonReply(await directFetch(endpoint, { redirect: 'error', signal, headers }), secrets);
      const entries = input.protocol === 'gemini' ? reply?.models : reply?.data;
      if (!Array.isArray(entries)) throw new Fault('probe_response', '此服务的模型目录格式无法识别，可手动填写模型 ID。');
      for (const item of entries) {
        if (input.protocol === 'gemini' && Array.isArray(item?.supportedGenerationMethods) && !item.supportedGenerationMethods.includes('generateContent')) continue;
        const rawId = input.protocol === 'gemini' ? item?.name : item?.id;
        if (typeof rawId !== 'string') continue;
        const id = (input.protocol === 'gemini' ? rawId.replace(/^models\//, '') : rawId).trim();
        if (!id || id.length > 200 || seen.has(id)) continue;
        guard(id, 'model', secrets);
        if (models.length >= 500) { truncated = true; break; }
        seen.add(id);
        models.push({ id, name: typeof item.display_name === 'string' ? redact(item.display_name.slice(0, 200), secrets)
          : typeof item.displayName === 'string' ? redact(item.displayName.slice(0, 200), secrets) : id });
      }
      const token = input.protocol === 'gemini' ? reply.nextPageToken
        : input.protocol === 'anthropic_messages' && reply.has_more ? reply.last_id : undefined;
      if (!token || truncated) break;
      if (typeof token !== 'string' || token.length > 2000) throw new Fault('probe_response', '模型目录分页数据无效。');
      endpoint.searchParams.set(input.protocol === 'gemini' ? 'pageToken' : 'after_id', token);
      if (page === 4) truncated = true;
    }
    return { models, elapsed_ms: Date.now() - started, truncated };
  } catch (error) {
    if (error instanceof Fault) throw error;
    if (signal.aborted) throw new Fault('probe_timeout', '请求在 15 秒内未完成，请检查网络和供应商状态。');
    throw new Fault('probe_network', '无法连接供应商，请检查地址、网络和服务状态。');
  }
}
