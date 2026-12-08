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
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stopping = true; });
  try {
    stopHeartbeat = startWorkerHeartbeat(db);
    if (process.argv.includes('--once')) { await runOne(db, dir, undefined, () => stopping); return; }
    process.stdout.write(`AI Orchestrator worker ready (${dir}).\n`);
    while (!stopping) if (!(await runOne(db, dir, undefined, () => stopping))) await delay(500);
  } finally {
    try { stopHeartbeat?.(); }
    finally { db.close(); }
  }
}

main().catch(() => { process.stderr.write('AI Orchestrator worker stopped. Check Node 24 and local storage.\n'); process.exitCode = 1; });
