import { z } from 'zod';

const text = z.string().trim().min(1).max(16000);
const key = z.string().trim().min(1).max(160);
const list = z.array(text).max(32).default([]);
const step = z.strictObject({ kind: z.enum(['local', 'model']), description: text });
export const role = z.enum(['analysis', 'development', 'testing', 'documentation', 'review']);
export const binding = z.strictObject({ source: z.enum(['cockpit','cc-switch','cc-switch-dsh']), provider: key, model: key,
  reasoning_effort: z.enum(['low','high','max']).optional() });
export const roleMap = z.partialRecord(role, binding);
export const workflow = z.strictObject({ title: text, goal: text, worktree: text, idempotency_key: key,
  stages: z.array(role).min(1).max(5).refine(xs => new Set(xs).size === xs.length, 'Use each role once.'),
  overrides: roleMap.optional() });
export type Binding = z.infer<typeof binding>;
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
export type Create = z.infer<typeof create>;
export type Progress = z.infer<typeof progress>;
export type Delegate = z.infer<typeof delegate>;
