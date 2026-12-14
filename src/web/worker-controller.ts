import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Fault } from '../protection.js';
import { workerStatus } from '../worker-status.js';

export type WorkerLogEntry = { time: number; stream: 'stdout' | 'stderr' | 'system'; text: string };
export type WorkerExitInfo = { at: number; code: number | null; signal: string | null };
export type WorkerControlState = {
  managed_pid: number | null;
  managed_running: boolean;
  stopping: boolean;
  started_at: number | null;
  last_exit: WorkerExitInfo | null;
  logs: WorkerLogEntry[];
};
export type WorkerActionResult = {
  action: 'started' | 'already_running' | 'external_online' | 'stopped' | 'already_stopped' | 'external_only';
  message: string;
};

const MAX_LOGS = 40;

/** Supervise an optional child worker process from the local Web monitor without managing external workers. */
export class WorkerController {
  private child: ChildProcess | null = null;
  private stopping = false;
  private startedAt: number | null = null;
  private lastExit: WorkerExitInfo | null = null;
  private logs: WorkerLogEntry[] = [];
  private exitPromise: Promise<void> | null = null;
  private pending: Promise<unknown> | null = null;
  private workerEntry: string;

  constructor(private db: DatabaseSync, private dir: string, workerEntry?: string) {
    this.workerEntry = workerEntry ?? fileURLToPath(new URL('../worker.js', import.meta.url));
  }

  private pushLog(stream: WorkerLogEntry['stream'], text: string) {
    const clean = text.trimEnd();
    if (!clean) return;
    this.logs.push({ time: Date.now(), stream, text: clean.slice(0, 500) });
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
  }

  private attachOutput(stream: NodeJS.ReadableStream | null, kind: 'stdout' | 'stderr') {
    if (!stream) return;
    let buffer = '';
    stream.on('data', (chunk: Buffer | string) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) this.pushLog(kind, line);
    });
    stream.on('end', () => {
      if (buffer) {
        this.pushLog(kind, buffer);
        buffer = '';
      }
    });
  }

  private isManagedAlive() {
    return Boolean(this.child && this.child.exitCode === null && this.child.signalCode === null && !this.child.killed);
  }

  state(): WorkerControlState {
    const running = this.isManagedAlive();
    return {
      managed_pid: running ? (this.child?.pid ?? null) : null,
      managed_running: running,
      stopping: running && this.stopping,
      started_at: running ? this.startedAt : null,
      last_exit: this.lastExit,
      logs: this.logs.slice()
    };
  }

  private async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    while (this.pending) await this.pending.catch(() => {});
    const task = fn();
    this.pending = task;
    try { return await task; }
    finally {
      if (this.pending === task) this.pending = null;
    }
  }

  start(): Promise<WorkerActionResult> {
    return this.runExclusive(async () => {
      if (this.isManagedAlive()) {
        return { action: 'already_running', message: 'Web 托管 Worker 已在运行。' };
      }
      if (workerStatus(this.db).online > 0) {
        return { action: 'external_online', message: '已有外部 Worker 正在运行，无需重复启动。' };
      }
      this.stopping = false;
      this.lastExit = null;
      this.startedAt = Date.now();
      this.pushLog('system', '正在启动 Web 托管 Worker…');
      const child = spawn(process.execPath, [this.workerEntry], {
        env: { ...process.env, AI_ORCHESTRATOR_HOME: resolve(this.dir) },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true
      });
      this.child = child;
      this.attachOutput(child.stdout, 'stdout');
      this.attachOutput(child.stderr, 'stderr');
      let spawnError: Error | null = null;
      let exitedEarly = false;
      this.exitPromise = new Promise<void>(resolveExit => {
        child.once('error', error => {
          spawnError = error;
          exitedEarly = true;
          this.lastExit = { at: Date.now(), code: null, signal: null };
          this.pushLog('system', `Worker 启动失败：${error.message}`);
          if (this.child === child) {
            this.child = null;
            this.stopping = false;
          }
          resolveExit();
        });
        child.once('exit', (code, signal) => {
          exitedEarly = true;
          this.lastExit = { at: Date.now(), code, signal };
          this.pushLog('system', `Worker 已退出（code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}）。`);
          if (this.child === child) {
            this.child = null;
            this.stopping = false;
          }
          resolveExit();
        });
      });

      const deadline = Date.now() + 3500;
      while (Date.now() < deadline) {
        if (spawnError) throw new Fault('worker_start_failed', `Worker 启动失败：${(spawnError as Error).message}`);
        if (exitedEarly) throw new Fault('worker_start_failed', 'Worker 启动后立即退出，请查看日志和 Node 24 环境。');
        const pid = child.pid;
        if (pid && workerStatus(this.db).instances.some(instance => instance.pid === pid)) {
          return { action: 'started', message: `Worker 已启动（PID ${pid}）。` };
        }
        await delay(60);
      }
      if (this.isManagedAlive() && child.pid) {
        return { action: 'started', message: `Worker 已启动（PID ${child.pid}）。` };
      }
      throw new Fault('worker_start_failed', 'Worker 未能在预期时间内注册心跳。');
    });
  }

  stop(): Promise<WorkerActionResult> {
    return this.runExclusive(async () => {
      if (!this.isManagedAlive() || !this.child) {
        if (workerStatus(this.db).online > 0) {
          return { action: 'external_only', message: '当前在线的是外部启动的 Worker，请在原终端停止。' };
        }
        return { action: 'already_stopped', message: 'Worker 当前未运行。' };
      }
      await this.terminateManaged();
      return { action: 'stopped', message: 'Worker 已停止。' };
    });
  }

  private async terminateManaged() {
    const child = this.child;
    const waitExit = this.exitPromise;
    if (!child || !waitExit || !this.isManagedAlive()) return;
    this.stopping = true;
    this.pushLog('system', '正在发送停止信号给 Worker…');
    try {
      if (child.connected) child.send('stop');
      else child.kill();
    } catch {
      try { child.kill(); } catch { /* Already exiting. */ }
    }
    const timer = setTimeout(() => {
      if (this.child === child && this.isManagedAlive()) {
        this.pushLog('system', 'Worker 未及时响应优雅停止，正在强制结束进程…');
        try { child.kill(); } catch { /* Ignore kill race. */ }
      }
    }, 4000);
    timer.unref();
    try { await waitExit; }
    finally { clearTimeout(timer); }
  }

  async close() {
    if (this.pending) await this.pending.catch(() => {});
    await this.terminateManaged();
  }
}
