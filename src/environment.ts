import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { checkRouter, rolesInOrder } from './auto-config.js';
import { resolveProfile } from './catalog.js';
import { modelEndpoint, providerAuth, validateEndpoint } from './model-endpoint.js';
import { probeModelConnection } from './provider-probe.js';
import { probeJevConnection } from './jev.js';
import { Fault, fingerprint, guard } from './protection.js';
import { workerStatus } from './worker-status.js';

const targetId = z.enum(['router', 'analysis', 'development', 'testing', 'documentation', 'review']);
const testRequest = z.strictObject({ targets: z.array(targetId).min(1).max(6) });
type TargetId = z.infer<typeof targetId>;
type ProbeResult = { status: 'running' | 'passed' | 'failed'; checked_at: number; elapsed_ms: number | null; message: string; shared_with: string[] };
type Target = { id: TargetId; configured: boolean; provider: string | null; model: string | null; message: string;
  signature: string; run?: () => Promise<unknown> };
export type EnvironmentTransport = { role?: typeof fetch; router?: typeof fetch };

/** Local checks are free of model requests; explicit probes use Web credentials and never create tasks. */
export class EnvironmentMonitor {
  private results = new Map<TargetId, { signature: string; result: ProbeResult }>();
  private busy = false;

  constructor(private db: DatabaseSync, private dir: string, private transport: EnvironmentTransport = {}) {}

  private targets(): Target[] {
    const router = checkRouter(this.dir);
    const decision: Target = router.issue
      ? { id: 'router', configured: false, provider: 'opencode-go', model: 'jev-1.14', message: '决策配置或密钥缺失，请打开决策设置。', signature: 'missing' }
      : { id: 'router', configured: true, provider: router.config!.provider, model: router.config!.model,
        message: router.config!.proxy_url ? '已配置决策代理' : '直连决策服务',
        signature: fingerprint(['router', router.config, router.key]),
        run: () => probeJevConnection(router.key!, router.config!.proxy_url, this.transport.router) };
    return [decision, ...rolesInOrder.map((id): Target => {
      let profile;
      let endpoint;
      try {
        profile = resolveProfile(this.dir, { role: id });
        guard([profile.binding, profile.model, profile.base_url], 'role', profile.secrets);
        endpoint = validateEndpoint(profile.base_url);
      } catch {
        return { id, configured: false, provider: null, model: null, message: '角色模型未配置或配置无效，请打开模型设置。', signature: 'missing' };
      }
      const auth = providerAuth(profile.protocol, profile.auth);
      if (auth !== 'none' && !profile.apiKey) return { id, configured: false, provider: profile.alias, model: profile.model,
        message: '当前 Web 进程缺少此模型的密钥。', signature: 'missing' };
      const probe = { base_url: profile.base_url, protocol: profile.protocol, auth: profile.auth,
        endpoint_mode: profile.endpointMode, model: profile.model, apiKey: profile.apiKey,
        reasoning_effort: profile.binding.reasoning_effort, secrets: profile.secrets };
      // Compare effective connections, including credential and reasoning settings, rather than role aliases.
      const signature = fingerprint([modelEndpoint(endpoint, probe.protocol, probe.endpoint_mode, probe.model), probe.protocol,
        auth, probe.model, auth === 'none' ? null : probe.apiKey, probe.reasoning_effort]);
      return { id, configured: true, provider: profile.alias, model: profile.model, message: '从 Web 测试', signature,
        run: () => probeModelConnection(probe, this.transport.role) };
    })];
  }

  view() {
    const worker = workerStatus(this.db);
    const queued = Number(this.db.prepare("SELECT count(*) AS count FROM automation WHERE status='queued'").get()!.count);
    const targets = this.targets().map(({ signature, run, ...target }) => {
      const stored = this.results.get(target.id);
      return { ...target, result: stored?.signature === signature ? stored.result : null };
    });
    const workerEntry = fileURLToPath(new URL('./worker.js', import.meta.url));
    const quote = (value: string) => `'${value.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''")}'`;
    const command = process.platform === 'win32'
      ? `$env:AI_ORCHESTRATOR_HOME = ${quote(resolve(this.dir))}\n& ${quote(process.execPath)} ${quote(workerEntry)}`
      : `AI_ORCHESTRATOR_HOME=${quote(resolve(this.dir))} ${quote(process.execPath)} ${quote(workerEntry)}`;
    return { checked_at: Date.now(), testing: this.busy, scope: 'web', worker: { ...worker, queued, command },
      runtime: { node_version: process.version, store: join(resolve(this.dir), 'tasks.sqlite') }, targets };
  }

  async test(body: unknown) {
    const { targets: requested } = testRequest.parse(body);
    if (this.busy) throw new Fault('probe_busy', '已有环境连接检查正在进行，请等待完成。');
    const selected = this.targets().filter(target => requested.includes(target.id) && target.run);
    const groups = new Map<string, Target[]>();
    for (const target of selected) groups.set(target.signature, [...(groups.get(target.signature) ?? []), target]);
    this.busy = true;
    try {
      const queue = [...groups.values()];
      for (const group of queue) for (const target of group) {
        this.results.set(target.id, { signature: target.signature, result: { status: 'running', checked_at: Date.now(), elapsed_ms: null,
          message: '等待测试', shared_with: group.filter(peer => peer.id !== target.id).map(peer => peer.id) } });
      }
      const consume = async () => {
        for (;;) {
          const group = queue.shift();
          if (!group) return;
          const started = Date.now();
          let status: ProbeResult['status'] = 'passed';
          let message = '连接测试通过';
          for (const target of group) this.results.get(target.id)!.result.message = '正在测试';
          try { await group[0].run!(); }
          catch (error) { status = 'failed'; message = error instanceof Fault ? error.message : '连接检查失败，请检查配置与网络。'; }
          for (const target of group) this.results.set(target.id, { signature: target.signature, result: {
            status, checked_at: Date.now(), elapsed_ms: Date.now() - started, message,
            shared_with: group.filter(peer => peer.id !== target.id).map(peer => peer.id)
          } });
        }
      };
      await Promise.all([consume(), consume()]);
    } finally { this.busy = false; }
    return this.view();
  }
}
