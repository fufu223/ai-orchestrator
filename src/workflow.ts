import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { Binding, Role, workflow } from './contract.js';
import { checkRole } from './auto-config.js';
import { configuredSecrets } from './catalog.js';
import { snapshot } from './worktree.js';
import { Fault, fingerprint, guard } from './protection.js';
import { transaction } from './database.js';

type Phase = Role | 'apply_patch' | 'run_tests' | 'write_docs';
type Plan = { remaining: Phase[]; roles: Partial<Record<Role, Binding>> };
const stages: Record<Role, Phase[]> = {
  analysis: ['analysis'], development: ['development','apply_patch'], testing: ['testing','run_tests'],
  documentation: ['documentation','write_docs'], review: ['review']
};
const descriptions: Record<Phase,string> = {
  analysis: 'Investigate the request and deliver an evidence-based analysis.', development: 'Propose the implementation or repair.',
  testing: 'Design test cases and expected outcomes.', documentation: 'Draft documentation based on observed outcomes.',
  review: 'Review the supplied facts.', apply_patch: 'Inspect and apply the proposed changes locally.',
  run_tests: 'Run the project build/tests locally and record command, exit code and results.',
  write_docs: 'Review and write the documentation locally.'
};

function next(db: DatabaseSync, task: string, plan: Plan) {
  const phase = plan.remaining.shift();
  db.prepare('UPDATE tasks SET workflow=?,closed=? WHERE id=?').run(JSON.stringify(plan), phase ? 0 : 1, task);
  if (!phase) return null;
  const binding = plan.roles[phase as Role];
  const step = randomUUID();
  db.prepare(`INSERT INTO steps(id,task_id,seq,kind,description,phase,assignment)
    SELECT ?,?,coalesce(max(seq),0)+1,?,?,?,? FROM steps WHERE task_id=?`).run(step, task,
      binding ? 'model' : 'local', descriptions[phase], phase, binding ? JSON.stringify(binding) : null, task);
  return step;
}

export function beginAutomaticWorkflow(db: DatabaseSync, task: string, selected: Role[], roles: Plan['roles'], write: boolean) {
  const remaining = selected.flatMap(role => stages[role]);
  return next(db, task, { remaining: write ? remaining : remaining.filter(phase => phase !== 'write_docs'), roles });
}

// The caller owns the transaction that completes the preceding step.
export function advanceWorkflow(db: DatabaseSync, task: string, failed = false) {
  const row = db.prepare('SELECT workflow FROM tasks WHERE id=?').get(task);
  if (!row?.workflow) return null;
  const plan: Plan = JSON.parse(String(row.workflow));
  if (failed) {
    const auto = db.prepare('SELECT repairs FROM automation WHERE task_id=?').get(task);
    if (auto && (!plan.roles.development || Number(auto.repairs) >= 1)) {
      db.prepare("UPDATE automation SET status='failed', blocker=?, owner=NULL, claimed_at=NULL WHERE task_id=?")
        .run(JSON.stringify({ code: 'tests_failed', message: 'Configured verification returned a nonzero exit code.' }), task);
      return null;
    }
    if (auto) db.prepare('UPDATE automation SET repairs=repairs+1 WHERE task_id=?').run(task);
    plan.remaining.unshift(...(plan.roles.development ? stages.development : ['apply_patch' as const]), 'run_tests');
  }
  return next(db, task, plan);
}

export function startWorkflow(db: DatabaseSync, dir: string, input: z.infer<typeof workflow>) {
  guard(input, 'input', configuredSecrets(dir));
  const hash = fingerprint(input);
  const existing = () => {
    if (db.prepare('SELECT 1 FROM task_submission_aliases WHERE create_key=?').get(input.idempotency_key))
      throw new Fault('key_conflict', '该提交键已用于自动任务。');
    const row = db.prepare(`SELECT t.id task_id,s.id step_id,t.input_hash FROM tasks t JOIN steps s ON s.task_id=t.id
      WHERE t.create_key=? AND s.seq=1`).get(input.idempotency_key);
    if (!row) return;
    if (row.input_hash !== hash) throw new Fault('key_conflict','Workflow key belongs to different input.');
    return { task_id: row.task_id, step_id: row.step_id };
  };
  const replay = existing(); if (replay) return replay;
  const tree = snapshot(input.worktree);
  const plan: Plan = { remaining: input.stages.flatMap(role => stages[role]), roles: {} };
  for (const role of input.stages) {
    const selected = checkRole(dir, role, input.overrides?.[role]);
    if ('issue' in selected) throw new Fault('role_unconfigured', `${selected.issue.message} File: ${selected.issue.path}`, selected.issue.field);
    plan.roles[role] = selected.binding;
  }
  return transaction(db, () => {
    const raced = existing(); if (raced) return raced;
    const task = randomUUID();
    db.prepare('INSERT INTO tasks(id,title,goal,snapshot,create_key,input_hash,created) VALUES(?,?,?,?,?,?,?)')
      .run(task,input.title,input.goal,JSON.stringify(tree),input.idempotency_key,hash,Date.now());
    return { task_id: task, step_id: next(db, task, plan) };
  });
}
