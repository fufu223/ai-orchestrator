import { Agent, ProxyAgent, type Dispatcher } from 'undici';

const direct = new Agent();

function fetchWith(dispatcher: Dispatcher, input: Parameters<typeof fetch>[0], init?: RequestInit) {
  const options = { ...init, dispatcher };
  return fetch(input, options);
}

export const directFetch: typeof fetch = (input, init) => fetchWith(direct, input, init);

export function routerTransport(proxyUrl: string) {
  const proxy = new ProxyAgent(proxyUrl);
  const send: typeof fetch = (input, init) => fetchWith(proxy, input, init);
  return { send, close: () => proxy.destroy() };
}
