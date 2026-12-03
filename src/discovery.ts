import type { DatabaseSync } from 'node:sqlite';
import { snapshot } from './worktree.js';

// Return candidates for the caller to identify before continuing by ID.
export function findTasks(db: DatabaseSync, input: { worktree: string; query?: string; limit?: number }) {
  const { root } = snapshot(input.worktree);
  const query = input.query?.trim() ?? '';
  const limit = input.limit ?? 10;
  const collation = process.platform === 'win32' ? 'NOCASE' : 'BINARY';
  const rows = db.prepare(`SELECT t.id AS task_id, t.title, t.created,
      CASE WHEN a.task_id IS NULL THEN 'manual' ELSE 'automatic' END AS mode,
      COALESCE(a.status, CASE WHEN t.closed THEN 'done' ELSE 'open' END) AS status,
      json_extract(a.blocker, '$.code') AS blocker
    FROM tasks t LEFT JOIN automation a ON a.task_id=t.id
    WHERE json_extract(t.snapshot,'$.root') = ? COLLATE ${collation}
      AND (instr(lower(t.title),lower(?)) > 0 OR instr(lower(t.goal),lower(?)) > 0)
    ORDER BY t.created DESC, t.rowid DESC LIMIT ?`).all(root, query, query, limit + 1);
  return { candidates: rows.slice(0, limit), has_more: rows.length > limit };
}
