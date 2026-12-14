import { setTimeout as delay } from 'node:timers/promises';
import { runOne } from './automation.js';
import { configHome } from './catalog.js';
import { openStore } from './database.js';
import { startWorkerHeartbeat } from './worker-status.js';

async function main() {
  const dir = configHome();
  const db = openStore(dir);
  let stopHeartbeat: (() => void) | undefined;
  let stopping = false;
  const controller = new AbortController();
  const requestStop = () => {
    if (stopping) return;
    stopping = true;
    controller.abort();
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, requestStop);
  process.on('message', message => {
    if (message === 'stop' || (message && typeof message === 'object' && (message as { type?: string }).type === 'stop')) {
      requestStop();
    }
  });
  process.once('disconnect', requestStop);
  try {
    stopHeartbeat = startWorkerHeartbeat(db);
    if (process.argv.includes('--once')) { await runOne(db, dir, undefined, () => stopping); return; }
    process.stdout.write(`AI Orchestrator worker ready (${dir}).\n`);
    while (!stopping) {
      if (!(await runOne(db, dir, undefined, () => stopping))) {
        if (stopping) break;
        try { await delay(500, undefined, { signal: controller.signal }); }
        catch { /* Aborted on stop request. */ }
      }
    }
  } finally {
    try { stopHeartbeat?.(); }
    finally {
      db.close();
      process.removeAllListeners('message');
      if (process.connected) process.disconnect();
    }
  }
}

main().catch(() => { process.stderr.write('AI Orchestrator worker stopped. Check Node 24 and local storage.\n'); process.exitCode = 1; });
