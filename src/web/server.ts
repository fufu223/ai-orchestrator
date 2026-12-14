import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { ZodError } from 'zod';
import { configuredSecrets, deleteProvider, listProviders, listRoleModels, listRouterSettings, saveProvider, saveRoleModels, saveRouterSettings } from '../catalog.js';
import { resolveTask } from '../automation.js';
import { resolve as taskResolution } from '../contract.js';
import { Fault, redact } from '../protection.js';
import { getTask, listTasks, workerOverview } from './read.js';
import { probeProvider } from '../provider-probe.js';
import { EnvironmentMonitor, type EnvironmentTransport } from '../environment.js';
import { WorkerController } from './worker-controller.js';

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
export type WebOptions = { port?: number; host?: string; log?: (message: string) => void; environmentTransport?: EnvironmentTransport };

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

async function readSettingsBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32768) {
      req.resume();
      throw new Fault('payload_too_large', '模型设置请求过大。');
    }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Fault('invalid_json', '请求必须是有效的 JSON。'); }
}

export async function startWebServer(db: DatabaseSync, dir: string, options: WebOptions = {}): Promise<WebServer> {
  const host = options.host ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', 'localhost'].includes(host))
    throw new Error('The monitor only binds to a loopback address (127.0.0.1 or ::1).');
  const log = options.log ?? (() => {});
  let probesRunning = 0;
  const environment = new EnvironmentMonitor(db, dir, options.environmentTransport);
  const worker = new WorkerController(db, dir);
  const server = createServer((req, res) => {
    void route(req, res).catch(error => {
      if (req.aborted || res.destroyed) return;
      log(`monitor request failed: ${(error as Error).name}`);
      if (!res.headersSent) sendError(res, 500, 'internal_error', '无法读取或更新本机数据。');
      else res.destroy();
    });
  });
  async function route(req: IncomingMessage, res: ServerResponse) {
    const port = (server.address() as AddressInfo).port;
    const authority = req.headers.host?.toLowerCase();
    if (!authority || !['127.0.0.1', '[::1]', 'localhost'].some(name =>
      authority === `${name}:${port}` || (port === 80 && authority === name))) {
      sendError(res, 403, 'invalid_host', '请使用本机监控地址。');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (path === '/api/worker/start' || path === '/api/worker/stop') {
      if (req.method !== 'POST') { sendError(res, 405, 'method_not_allowed', '此接口不支持该请求方法。'); return; }
      if (req.headers.origin !== `http://${authority}`) {
        sendError(res, 403, 'invalid_origin', '请从本机监控页面控制 Worker。');
        return;
      }
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        sendError(res, 415, 'unsupported_media_type', 'Worker 控制请求必须使用 JSON。');
        return;
      }
      try {
        const result = path.endsWith('/start') ? await worker.start() : await worker.stop();
        sendJson(res, 200, { ...result, worker: workerOverview(db, dir, worker.state()) }, redactor(dir));
      } catch (error) {
        if (error instanceof Fault) sendError(res, error.code === 'worker_start_failed' ? 500 : 400, error.code, error.message);
        else throw error;
      }
      return;
    }
    if (path === '/api/environment/test' && req.method === 'POST') {
      if (req.headers.origin !== `http://${authority}`) { sendError(res, 403, 'invalid_origin', '请从本机监控页面测试连接。'); return; }
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        sendError(res, 415, 'unsupported_media_type', '连接检查请求必须使用 JSON。'); return;
      }
      try { sendJson(res, 200, await environment.test(await readSettingsBody(req)), redactor(dir)); }
      catch (error) {
        if (error instanceof ZodError) sendError(res, 400, 'invalid_probe', '请选择有效的环境检查项。');
        else if (error instanceof Fault) sendError(res, error.code === 'probe_busy' ? 429 : error.code === 'payload_too_large' ? 413 : 400, error.code, error.message);
        else throw error;
      }
      return;
    }
    const providerSettings = path === '/api/settings/providers';
    const modelSettings = path === '/api/settings/models';
    const routerSettings = path === '/api/settings/router';
    const probeAction = path === '/api/settings/providers/models' ? 'models'
      : path === '/api/settings/providers/test' ? 'test' : null;
    if ((req.method === 'PUT' && (modelSettings || providerSettings || routerSettings)) || (req.method === 'POST' && probeAction)) {
      if (req.headers.origin !== `http://${authority}`) {
        sendError(res, 403, 'invalid_origin', '请在本机监控页面中保存模型设置。');
        return;
      }
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        sendError(res, 415, 'unsupported_media_type', '模型设置请求必须使用 JSON。');
        return;
      }
      try {
        const body = await readSettingsBody(req);
        if (probeAction) {
          if (probesRunning >= 2) {
            sendError(res, 429, 'probe_busy', '已有连接检查正在进行，请稍后重试。');
            return;
          }
          probesRunning++;
          try { sendJson(res, 200, await probeProvider(dir, probeAction, body), redactor(dir)); }
          finally { probesRunning--; }
        } else sendJson(res, 200, routerSettings ? saveRouterSettings(dir, body) : providerSettings ? saveProvider(dir, body) : saveRoleModels(dir, body), redactor(dir));
      } catch (error) {
        if (error instanceof ZodError) sendError(res, 400, 'invalid_settings', '请检查角色和模型填写格式。');
        else if (error instanceof Fault) {
          const status = error.code === 'stale_settings' ? 409 : error.code === 'provider_unconfigured' ? 503
            : error.code === 'payload_too_large' ? 413 : error.code === 'probe_timeout' ? 504
              : ['probe_upstream', 'probe_response', 'probe_network'].includes(error.code) ? 502 : 400;
          sendError(res, status, error.code, error.code === 'sensitive_data' ? '模型设置中不能包含凭据。' : error.message);
        } else throw error;
      }
      return;
    }
    const deleteProviderMatch = /^\/api\/settings\/providers\/([^/]+)$/.exec(path);
    if (req.method === 'DELETE' && deleteProviderMatch) {
      if (req.headers.origin !== `http://${authority}`) {
        sendError(res, 403, 'invalid_origin', '请在本机监控页面中删除供应商。');
        return;
      }
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        sendError(res, 415, 'unsupported_media_type', '删除供应商请求必须使用 JSON。');
        return;
      }
      try {
        const id = decodeURIComponent(deleteProviderMatch[1]!);
        const body = await readSettingsBody(req);
        sendJson(res, 200, deleteProvider(dir, id, body), redactor(dir));
      } catch (error) {
        if (error instanceof ZodError) sendError(res, 400, 'invalid_settings', '请检查删除请求参数。');
        else if (error instanceof Fault) {
          const status = error.code === 'not_found' ? 404 : error.code === 'stale_settings' ? 409 : error.code === 'payload_too_large' ? 413 : 400;
          sendError(res, status, error.code, error.message);
        } else throw error;
      }
      return;
    }
    const taskActionMatch = /^\/api\/tasks\/([^/]+)\/actions$/.exec(path);
    if (req.method === 'POST' && taskActionMatch) {
      if (req.headers.origin !== `http://${authority}`) {
        sendError(res, 403, 'invalid_origin', '请从本机监控页面执行任务操作。');
        return;
      }
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        sendError(res, 415, 'unsupported_media_type', '任务操作请求必须使用 JSON。');
        return;
      }
      try {
        const id = decodeURIComponent(taskActionMatch[1]!);
        const body = await readSettingsBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Fault('invalid_action', '任务操作请求必须是 JSON 对象。');
        const input = taskResolution.parse({ ...(body as Record<string, unknown>), task_id: id });
        const result = resolveTask(db, input);
        sendJson(res, 200, result, redactor(dir));
      } catch (error) {
        if (error instanceof ZodError) sendError(res, 400, 'invalid_action', '请检查任务操作及调用 ID。');
        else if (error instanceof Fault) {
          const status = error.code === 'not_found' ? 404 : error.code === 'authorization_required' ? 403 : 400;
          const message = {
            not_found: '找不到该自动任务。',
            authorization_required: '请确认是否重试这一次上游调用。',
            invalid_retry: '当前调用已不处于可重试状态，请刷新任务详情。',
            invalid_transition: '请先解决页面显示的阻塞原因，再继续原任务。'
          }[error.code] ?? error.message;
          sendError(res, status, error.code, message);
        } else throw error;
      }
      return;
    }
    if (req.method !== 'GET') { sendError(res, 405, 'method_not_allowed', '此接口不支持该请求方法。'); return; }
    if (modelSettings || providerSettings || routerSettings) {
      try { sendJson(res, 200, routerSettings ? listRouterSettings(dir) : providerSettings ? listProviders(dir) : listRoleModels(dir), redactor(dir)); }
      catch (error) {
        if (!(error instanceof Fault)) throw error;
        sendError(res, 503, error.code, error.message);
      }
      return;
    }
    const scrub = redactor(dir);
    if (path === '/api/worker') { sendJson(res, 200, workerOverview(db, dir, worker.state()), scrub); return; }
    if (path === '/api/environment') {
      const view = environment.view();
      const control = worker.state();
      sendJson(res, 200, {
        ...view,
        worker: {
          ...view.worker,
          instances: view.worker.instances.map(instance => ({
            ...instance,
            managed: Boolean(control.managed_running && control.managed_pid === instance.pid)
          })),
          managed: {
            running: control.managed_running,
            stopping: control.stopping,
            pid: control.managed_pid,
            started_at: control.started_at,
            last_exit: control.last_exit
          }
        }
      }, scrub);
      return;
    }
    if (path === '/api/health') {
      const count = db.prepare('SELECT count(*) AS value FROM tasks').get() as { value: number };
      const exceptions = listTasks(db, { status: 'exceptions', limit: 6 });
      const recent = listTasks(db, { rootsOnly: true, limit: 6 });
      sendJson(res, 200, {
        ok: true,
        tasks: Number(count.value),
        now: exceptions.generated_at,
        counts: exceptions.counts,
        exceptions: exceptions.tasks,
        recent_tasks: recent.tasks,
        worker: workerOverview(db, dir, worker.state())
      }, scrub);
      return;
    }
    if (path === '/api/tasks') {
      const status = url.searchParams.get('status') ?? 'all';
      const query = (url.searchParams.get('q') ?? '').slice(0, 120);
      const limit = Number(url.searchParams.get('limit') ?? 100);
      const rootsOnly = url.searchParams.get('roots') === '1';
      sendJson(res, 200, listTasks(db, { status, q: query, limit: Number.isFinite(limit) ? limit : 100, rootsOnly }), scrub);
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
    close: async () => {
      server.closeAllConnections();
      await Promise.allSettled([
        new Promise<void>(resolve => server.close(() => resolve())),
        worker.close()
      ]);
    }
  };
}
