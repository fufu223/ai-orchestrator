import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';

export const heartbeatInterval = 3000;
export const heartbeatExpiry = 15000;

/** Register an instance in the same store it consumes, including while idle or awaiting a model. */
export function startWorkerHeartbeat(db: DatabaseSync) {
  const id = randomUUID();
  const started = Date.now();
  db.prepare('INSERT INTO workers(id,pid,host,started_at,heartbeat_at,node_version) VALUES(?,?,?,?,?,?)')
    .run(id, process.pid, hostname(), started, started, process.version);
  const beat = db.prepare('UPDATE workers SET heartbeat_at=? WHERE id=? AND stopped_at IS NULL');
  const timer = setInterval(() => {
    try { beat.run(Date.now(), id); }
    catch (error) {
      // Another process can hold the SQLite write lock. Let the next heartbeat try again.
      if ((error as { errcode?: number }).errcode !== 5) process.stderr.write('AI Orchestrator worker could not update its heartbeat.\n');
    }
  }, heartbeatInterval);
  timer.unref();
  return () => {
    clearInterval(timer);
    db.prepare('UPDATE workers SET stopped_at=? WHERE id=?').run(Date.now(), id);
  };
}

function processAlive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Check worker heartbeat records first so recycled OS PIDs do not masquerade as live owners. */
export function ownerAlive(db: DatabaseSync, pid: number, claimedAt: number, now = Date.now()): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const row = db.prepare(`SELECT stopped_at, heartbeat_at FROM workers
    WHERE host=? AND pid=? AND started_at<=? ORDER BY started_at DESC LIMIT 1`).get(hostname(), pid, claimedAt + 2000);
  if (row && (row.stopped_at !== null || Number(row.heartbeat_at) < now - heartbeatExpiry)) return false;
  return processAlive(pid);
}

/** A fresh heartbeat and live local process are both required; old instances cannot imply readiness. */
export function workerStatus(db: DatabaseSync, now = Date.now()) {
  const online = db.prepare(`SELECT pid,started_at,heartbeat_at,node_version FROM workers
    WHERE stopped_at IS NULL AND host=? AND heartbeat_at BETWEEN ? AND ? ORDER BY heartbeat_at DESC`)
    .all(hostname(), now - heartbeatExpiry, now).filter(row => processAlive(Number(row.pid)));
  const latest = db.prepare('SELECT heartbeat_at,stopped_at FROM workers WHERE host=? ORDER BY heartbeat_at DESC LIMIT 1').get(hostname());
  return {
    state: online.length ? 'online' : !latest ? 'not_seen' : latest.stopped_at !== null ? 'offline' : 'stale',
    online: online.length,
    last_seen: latest ? Number(latest.heartbeat_at) : null,
    instances: online.map(row => ({ pid: Number(row.pid), started_at: Number(row.started_at), heartbeat_at: Number(row.heartbeat_at), node_version: String(row.node_version) }))
  };
}
