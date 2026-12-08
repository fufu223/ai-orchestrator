import type { DatabaseSync } from 'node:sqlite';
import { Fault } from './protection.js';

export function taskRelation(db: DatabaseSync, id: string) {
  const row = db.prepare('SELECT parent_task_id,parent_step_id,root_task_id,relation,orchestration_id FROM tasks WHERE id=?').get(id);
  return {
    root_task_id: String(row?.root_task_id ?? id), parent_task_id: row?.parent_task_id as string | null ?? null,
    parent_step_id: row?.parent_step_id as string | null ?? null, relation: String(row?.relation ?? 'root'),
    orchestration_id: String(row?.orchestration_id ?? id)
  };
}

export function parentFor(db: DatabaseSync, parent: string, step: string, source: { root: string; branch: string; head: string }, mode: string) {
  const row = db.prepare(`SELECT t.snapshot,t.closed,s.status AS step_status,a.status,a.input FROM tasks t
    JOIN steps s ON s.task_id=t.id AND s.id=? JOIN automation a ON a.task_id=t.id WHERE t.id=?`).get(step, parent);
  if (!row || row.closed || row.step_status === 'done' || row.status === 'done' || row.status === 'failed' || row.status === 'running')
    throw new Fault('invalid_parent', 'Use a pending stage of a queued or paused automatic parent task.');
  const tree = JSON.parse(String(row.snapshot)) as typeof source;
  if (tree.root !== source.root || tree.branch !== source.branch || tree.head !== source.head)
    throw new Fault('invalid_parent', 'The child must use its parent’s worktree and revision.');
  if (mode === 'workspace_write' && JSON.parse(String(row.input)).mode !== 'workspace_write')
    throw new Fault('invalid_parent', 'A read-only task cannot have a write-enabled child.');
  return taskRelation(db, parent);
}

export function unfinishedChild(db: DatabaseSync, id: string) {
  const row = db.prepare(`SELECT t.id,a.status,a.blocker FROM tasks t JOIN automation a ON a.task_id=t.id
    WHERE t.parent_task_id=? AND a.status!='done'
      AND NOT (a.status='failed' AND EXISTS (
        SELECT 1 FROM events e WHERE e.task_id=? AND e.category='child_dismissed' AND e.idempotency_key='dismiss:' || t.id
      ))
    ORDER BY CASE a.status WHEN 'failed' THEN 0 WHEN 'blocked' THEN 1 ELSE 2 END,t.rowid LIMIT 1`).get(id, id);
  return row ? { id: String(row.id), status: String(row.status), blocker: row.blocker ? JSON.parse(String(row.blocker)) : null } : null;
}

export function taskActionState(db: DatabaseSync, id: string) {
  const row = db.prepare(`SELECT t.closed,a.status,a.blocker,a.next_retry_at FROM tasks t
    LEFT JOIN automation a ON a.task_id=t.id WHERE t.id=?`).get(id);
  const blocker = row?.blocker ? JSON.parse(String(row.blocker)) : null;
  const next_retry_at = row?.next_retry_at == null ? null : Number(row.next_retry_at);
  const child = row?.status === 'queued' ? unfinishedChild(db, id) : null;
  if (child) {
    const problem = child.status === 'failed' || child.status === 'blocked';
    return { status: problem ? 'blocked' : 'waiting_on_child', blocker: {
      code: problem ? 'child_blocked' : 'waiting_on_child',
      message: problem ? 'A required child task is blocked or failed.' : 'Waiting for a required child task.',
      child_task_id: child.id, child_status: child.status
    }, next_retry_at: null };
  }
  const status = row?.status === 'queued' && next_retry_at !== null ? 'retry_waiting' : String(row?.status ?? (row?.closed ? 'done' : 'open'));
  return { status, blocker, next_retry_at };
}

export function taskChildren(db: DatabaseSync, id: string) {
  return db.prepare(`SELECT t.id,t.title,t.created,(SELECT count(*) FROM tasks c WHERE c.parent_task_id=t.id) AS children_count,
    (SELECT s.phase FROM steps s WHERE s.task_id=t.id AND s.status!='done' ORDER BY s.seq LIMIT 1) AS phase
    FROM tasks t WHERE t.parent_task_id=? ORDER BY t.created,t.rowid`).all(id).map(row => {
    const task_id = String(row.id);
    return { task_id, title: String(row.title), ...taskRelation(db, task_id), ...taskActionState(db, task_id),
      phase: row.phase as string | null, updated: Number(row.created ?? 0), children_count: Number(row.children_count) };
  });
}
