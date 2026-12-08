import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function transaction<T>(db: DatabaseSync, fn: () => T, write = true): T {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (err) { db.exec('ROLLBACK'); throw err; }
}

export function openStore(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'tasks.sqlite'));
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL');
  transaction(db, () => {
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
    if (version === 9) return;
    if (version > 9 || version < 0) throw new Error('Unsupported database version');
    if (version === 0) db.exec(`
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL, snapshot TEXT NOT NULL,
        create_key TEXT UNIQUE, input_hash TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE steps (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), seq INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('local','model')), description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','done')),
        UNIQUE(task_id, id), UNIQUE(task_id, seq)
      ) STRICT;
      CREATE TABLE calls (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, step_id TEXT NOT NULL, input_hash TEXT NOT NULL,
        role TEXT NOT NULL, endpoint TEXT NOT NULL, model TEXT NOT NULL, summary TEXT NOT NULL, original_input TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('running','unknown','done')), owner INTEGER NOT NULL,
        attempt_no INTEGER NOT NULL, retry_of_call_id TEXT UNIQUE REFERENCES calls(id),
        started INTEGER NOT NULL, elapsed_ms INTEGER, result TEXT, usage TEXT, diagnostic TEXT,
        UNIQUE(step_id,attempt_no), FOREIGN KEY(task_id, step_id) REFERENCES steps(task_id,id)
      ) STRICT;
      CREATE TABLE events (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, step_id TEXT NOT NULL, idempotency_key TEXT,
        input_hash TEXT NOT NULL, category TEXT NOT NULL, summary TEXT NOT NULL, evidence TEXT NOT NULL,
        result TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(task_id,idempotency_key), FOREIGN KEY(task_id,step_id) REFERENCES steps(task_id,id)
      ) STRICT;
      PRAGMA user_version=1;
    `);
    if (version === 0 || version === 1) db.exec(`ALTER TABLE tasks ADD COLUMN workflow TEXT;
      ALTER TABLE steps ADD COLUMN phase TEXT;
      ALTER TABLE steps ADD COLUMN assignment TEXT;
      PRAGMA user_version=2;`);
    if (version < 3) db.exec(`CREATE TABLE automation (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id), input TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued','running','blocked','done','failed')),
      blocker TEXT, decision TEXT, bindings TEXT, retry_call TEXT, owner INTEGER, claimed_at INTEGER,
      checkout TEXT, repairs INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX automation_queue ON automation(status);
    PRAGMA user_version=3;`);
    if (version < 4) db.exec('ALTER TABLE automation ADD COLUMN changes TEXT; PRAGMA user_version=4;');
    if (version < 5) db.exec(`
      ALTER TABLE tasks ADD COLUMN created INTEGER;
      CREATE INDEX IF NOT EXISTS calls_task ON calls(task_id);
      CREATE INDEX IF NOT EXISTS events_task ON events(task_id);
      UPDATE tasks SET created=COALESCE(
        (SELECT MIN(started) FROM calls WHERE calls.task_id=tasks.id),
        (SELECT MIN(CAST(strftime('%s',created) AS INTEGER)*1000) FROM events WHERE events.task_id=tasks.id)
      ) WHERE created IS NULL;
      PRAGMA user_version=5;
    `);
    if (version < 6) db.exec(`
      ALTER TABLE tasks ADD COLUMN parent_task_id TEXT REFERENCES tasks(id);
      ALTER TABLE tasks ADD COLUMN root_task_id TEXT;
      ALTER TABLE tasks ADD COLUMN parent_step_id TEXT;
      ALTER TABLE tasks ADD COLUMN relation TEXT NOT NULL DEFAULT 'root';
      ALTER TABLE tasks ADD COLUMN orchestration_id TEXT;
      ALTER TABLE tasks ADD COLUMN result TEXT;
      ALTER TABLE automation ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE automation ADD COLUMN max_retries INTEGER NOT NULL DEFAULT 3;
      ALTER TABLE automation ADD COLUMN next_retry_at INTEGER;
      ALTER TABLE automation ADD COLUMN retry_policy TEXT;
      UPDATE tasks SET root_task_id=id WHERE root_task_id IS NULL;
      UPDATE tasks SET orchestration_id=id WHERE orchestration_id IS NULL;
      CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent_task_id);
      CREATE INDEX IF NOT EXISTS tasks_root ON tasks(root_task_id);
      CREATE INDEX IF NOT EXISTS automation_retry_queue ON automation(status,next_retry_at);
      PRAGMA user_version=6;
    `);
    if (version < 7) db.exec(`
      CREATE TABLE task_submission_aliases (
        create_key TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id),
        input_hash TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version=7;
    `);
    if (version < 8) db.exec(`
      CREATE TABLE IF NOT EXISTS workers (
        id TEXT PRIMARY KEY, pid INTEGER NOT NULL, host TEXT NOT NULL,
        started_at INTEGER NOT NULL, heartbeat_at INTEGER NOT NULL, stopped_at INTEGER,
        node_version TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version=8;
    `);
    if (version < 9) db.exec(`
      ALTER TABLE calls ADD COLUMN progress_state TEXT;
      ALTER TABLE calls ADD COLUMN last_progress_at INTEGER;
      PRAGMA user_version=9;
    `);
  });
  return db;
}
