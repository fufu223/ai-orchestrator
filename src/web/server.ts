import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { configuredSecrets } from '../catalog.js';
import { redact } from '../protection.js';
import { getTask, listTasks } from './read.js';

const assetRoot = fileURLToPath(new URL('../../web/', import.meta.url));
const assets = new Map<string, { file: string; type: string }>([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }]
]);
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin'
};

type Redactor = (value: unknown) => unknown;
export type WebServer = { url: string; port: number; close: () => Promise<void> };
export type WebOptions = { port?: number; host?: string; log?: (message: string) => void };

function redactor(dir: string): Redactor {
  const secrets = configuredSecrets(dir);
  const clean = (text: string) => redact(text, secrets);
  return function scrub(value: unknown): unknown {
    if (typeof value === 'string') return clean(value);
    if (Array.isArray(value)) return value.map(item => scrub(item));
    if (value && typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) result[key] = scrub(item);
      return result;
    }
    return value;
  };
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, cache = 'no-store') {
  res.writeHead(status, { ...securityHeaders, 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': cache });
  res.end(body);
}
function sendJson(res: ServerResponse, status: number, value: unknown, scrub: Redactor) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(scrub(value)));
}
function sendError(res: ServerResponse, status: number, code: string, message: string) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify({ error: { code, message } }));
}

export async function startWebServer(db: DatabaseSync, dir: string, options: WebOptions = {}): Promise<WebServer> {
  const host = options.host ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', 'localhost'].includes(host))
    throw new Error('The monitor only binds to a loopback address (127.0.0.1 or ::1).');
  const log = options.log ?? (() => {});
  const server = createServer((req, res) => {
    try { route(req, res); }
    catch (error) {
      log(`monitor request failed: ${(error as Error).name}`);
      if (!res.headersSent) sendError(res, 500, 'internal_error', 'The monitor could not read local task storage.');
      else res.destroy();
    }
  });
  function route(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'GET') { sendError(res, 405, 'method_not_allowed', 'The monitor is read-only.'); return; }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const scrub = redactor(dir);
    if (path === '/api/health') {
      const count = db.prepare('SELECT count(*) AS value FROM tasks').get() as { value: number };
      sendJson(res, 200, { ok: true, tasks: Number(count.value), now: Date.now() }, scrub);
      return;
    }
    if (path === '/api/tasks') {
      const status = url.searchParams.get('status') ?? 'all';
      const query = (url.searchParams.get('q') ?? '').slice(0, 120);
      const limit = Number(url.searchParams.get('limit') ?? 100);
      sendJson(res, 200, listTasks(db, { status, q: query, limit: Number.isFinite(limit) ? limit : 100 }), scrub);
      return;
    }
    const match = /^\/api\/tasks\/([^/]+)$/.exec(path);
    if (match) {
      const id = decodeURIComponent(match[1]!);
      const task = getTask(db, id);
      if (!task) sendError(res, 404, 'not_found', 'Task not found.');
      else sendJson(res, 200, task, scrub);
      return;
    }
    if (path.startsWith('/api/')) { sendError(res, 404, 'not_found', 'Unknown monitor endpoint.'); return; }
    const asset = assets.get(path);
    if (!asset) { send(res, 404, 'text/plain; charset=utf-8', 'Not found'); return; }
    try {
      const body = readFileSync(join(assetRoot, asset.file));
      send(res, 200, asset.type, body, 'no-cache');
    } catch {
      sendError(res, 404, 'asset_missing', `The monitor asset ${asset.file} is missing from this checkout.`);
    }
  }
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once('error', onError);
    server.listen(options.port ?? 8787, host, () => { server.off('error', onError); resolve(); });
  });
  server.on('error', error => log(`monitor server error: ${error.name}`));
  const port = (server.address() as AddressInfo).port;
  const shown = host === '::1' ? `[::1]` : host;
  return {
    url: `http://${shown}:${port}`,
    port,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    })
  };
}
