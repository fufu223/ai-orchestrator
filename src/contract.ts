import { isAbsolute } from 'node:path';
import { z } from 'zod';

const text = z.string().trim().min(1).max(16000);
const key = z.string().trim().min(1).max(160);
const list = z.array(text).max(32).default([]);
const step = z.strictObject({ kind: z.enum(['local', 'model']), description: text });
export const role = z.enum(['analysis', 'development', 'testing', 'documentation', 'review']);
export const binding = z.strictObject({ source: z.literal('local'), provider: key, model: key,
  reasoning_effort: z.enum(['low','high','max']).optional() });
export const roleMap = z.partialRecord(role, binding);
const retryPolicy = z.strictObject({ mode: z.enum(['manual', 'automatic']).default('automatic'), max_attempts: z.int().min(1).max(5).default(3), base_delay_ms: z.int().min(0).max(600_000).default(2000) });
const childFields = {
  parent_task_id: z.uuid().optional(), parent_step_id: z.uuid().optional(),
  relation: z.enum(['analysis_child', 'development_child', 'evidence_child', 'manual_follow_up']).optional()
};
const childCheck = (value: { parent_task_id?: string; parent_step_id?: string; relation?: string }, ctx: z.RefinementCtx) => {
  if (Boolean(value.parent_task_id) !== Boolean(value.parent_step_id) || (value.relation && !value.parent_task_id))
    ctx.addIssue({ code: 'custom', path: ['parent_task_id'], message: 'A child requires both the parent task and its stage.' });
};
export const workflow = z.strictObject({ title: text, goal: text, worktree: text, idempotency_key: key,
  stages: z.array(role).min(1).max(5).refine(xs => new Set(xs).size === xs.length, 'Use each role once.'),
  overrides: roleMap.optional() });
export type Binding = z.infer<typeof binding> & { profile?: 'direct' | 'catalog' };
export type Role = z.infer<typeof role>;
export const create = z.strictObject({
  title: text, goal: text, worktree: text, first_step: step, idempotency_key: key.optional()
});
export const progress = z.strictObject({
  task_id: z.uuid(), step_id: z.uuid(), idempotency_key: key,
  action: z.enum(['note', 'complete_local', 'follow_up', 'close_task']),
  category: z.enum(['verified', 'observation', 'decision', 'open_question']), summary: text,
  evidence: list, next_step: step.optional(), execution: z.strictObject({ command: text, exit_code: z.int(), summary: text }).optional()
});
export const delegate = z.strictObject({
  task_id: z.uuid(), step_id: z.uuid(), role,
  model: key.optional().describe('Local model name. Omit to use the role default.'),
  provider: key.optional().describe('Configured provider name, for example when a model has multiple suppliers.'),
  goal: text, constraints: list, facts: list, question: text, evidence: list,
  retry_of_call_id: z.uuid().optional(), user_authorization: text.optional()
});
export const resume = z.strictObject({ task_id: z.uuid() });
export const continuation = resume.extend({ action: z.enum(['inspect', 'resume', 'take_over_local']).default('inspect') });
export const find = z.strictObject({ worktree: text.refine(isAbsolute, 'Use an absolute worktree path.'),
  query: z.string().trim().min(1).max(160).optional(), limit: z.int().min(1).max(50).default(10) });
export type Continuation = z.infer<typeof continuation>;
export const submit = z.strictObject({
  title: text, goal: text, worktree: text, constraints: list, acceptance_criteria: list,
  mode: z.enum(['read_only', 'workspace_write']).default('read_only'), idempotency_key: key,
  retry_policy: retryPolicy.optional(), new_run: z.boolean().optional().describe('仅在用户明确要求独立新建同一任务时设为 true。'), ...childFields
}).superRefine(childCheck);
export const resolve = z.strictObject({ task_id: z.uuid(), action: z.enum(['resume', 'retry_call', 'retry_now', 'cancel']),
  call_id: z.uuid().optional(), user_authorization: text.optional() }).superRefine((value, ctx) => {
  const needsCall = value.action === 'retry_call' || value.action === 'retry_now';
  if (Boolean(value.call_id) !== needsCall)
    ctx.addIssue({ code: 'custom', path: ['call_id'], message: 'A retry requires its current call ID.' });
  if (Boolean(value.user_authorization) !== (value.action === 'retry_call'))
    ctx.addIssue({ code: 'custom', path: ['user_authorization'], message: 'Required only for an unknown call.' });
});
export type Submit = z.infer<typeof submit>;
export type Resolution = z.infer<typeof resolve>;
export type Create = z.infer<typeof create>;
export type Progress = z.infer<typeof progress>;
export type Delegate = z.infer<typeof delegate>;
