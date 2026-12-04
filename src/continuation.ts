import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Continuation, Progress } from './contract.js';
import { transaction } from './database.js';
import { automationView, resolveTask } from './automation.js';
import { Fault, fingerprint } from './protection.js';
import { recordProgress, effectiveStatus } from './tasks.js';

const patchFailures = new Set(['invalid_patch', 'patch_rejected']);
const takeover = 'manual_local_takeover';

function state(db: DatabaseSync, id: string) {
  const task = db.prepare('SELECT title,closed FROM tasks WHERE id=?').get(id);
  if (!task) throw new Fault('not_found', 'Task not found.');
  const auto = automationView(db, id);
  const step = db.prepare("SELECT id,kind,phase,status,description,assignment FROM steps WHERE task_id=? AND status!='done' ORDER BY seq LIMIT 1").get(id);
  const latest = step && db.prepare('SELECT id,role,status,owner,started,attempt_no,diagnostic FROM calls WHERE task_id=? AND step_id=? ORDER BY attempt_no DESC LIMIT 1').get(id,step.id);
  const callStatus = latest && effectiveStatus(latest);
  const status = auto?.status ?? (task.closed ? 'done' : callStatus ?? 'open');
  const blocker = auto?.blocker ?? null;
  const patchStep = !task.closed && step?.kind === 'local' && step.phase === 'apply_patch' && Boolean(auto?.checkout);
  const directions = () => {
    if (status === 'done') return {kind:'done',message:'Task completed.'};
    if (status === 'waiting_on_child' || status === 'retry_waiting')
      return {kind:'wait',message: status === 'waiting_on_child' ? 'The Worker is waiting for a required child task.' : 'The Worker will retry this stage at the scheduled time.'};
    if (blocker?.code === 'transient_retry_exhausted')
      return {kind:'retry_now',tool:'resolve_task',call_id:blocker.call_id,message:'Retry this rejected or unsent call on the same task.'};
    if (callStatus === 'unknown') {
      const retryable = !auto || (blocker?.code === 'unknown_call' && blocker.retryable);
      return {kind:'unknown_call',call_id:latest!.id,role:latest!.role,diagnostic:JSON.parse(String(latest!.diagnostic ?? 'null')),
        retryable:Boolean(retryable),tool:retryable ? (auto ? 'resolve_task' : 'delegate_model') : undefined,
        authorization:retryable ? `RETRY ${latest!.id}` : undefined,
        message:retryable ? 'Obtain explicit human authorization for this exact call before any retry. Use resume_task for original input and history.' : 'Inspect the unknown call and its history with resume_task.'};
    }
    if (auto) {
      if (status === 'running' || status === 'queued') return {kind:'wait',message:'The Worker owns the queued or running task.'};
      if (status === 'blocked' && blocker?.code === takeover && patchStep && step?.status === 'pending')
        return {kind:'record_progress',tool:'record_progress',message:'Apply the correction in the recorded checkout. Complete this same local step with category verified and evidence of the work.'};
      if (status === 'failed' && patchFailures.has(blocker?.code ?? '') && patchStep && step?.status === 'claimed')
        return {kind:'take_over_local',tool:'continue_task',message:'Use action take_over_local to repair the failed patch in the recorded checkout.'};
      if (status === 'blocked' && ['runner_required','configuration_required','worktree_changed','evidence_denied'].includes(blocker?.code ?? ''))
        return {kind:'resume',tool:'continue_task',message:'Correct the recorded blocker, then request action resume to queue the same task.'};
      return {kind:'inspect',tool:'resume_task',message:blocker?.message ?? 'Read the existing task history.'};
    }
    if (callStatus === 'running') return {kind:'wait',message:'A model request is in flight.'};
    if (step?.kind === 'model') return {kind:'delegate_model',tool:'delegate_model',message:'Continue the existing model step using its goal and assignment.'};
    return {kind:'record_progress',tool:'record_progress',message:step ? 'Complete the pending local step and record evidence.' : 'Use the last completed step to close the task or add a follow-up.'};
  };
  const current = step ?? db.prepare('SELECT id,kind,phase,status,description,assignment FROM steps WHERE task_id=? ORDER BY seq DESC LIMIT 1').get(id);
  return {task_id:id,title:task.title,mode:auto ? 'automatic' : 'manual',status,step:current ? {...current,id:String(current.id),assignment:JSON.parse(String(current.assignment ?? 'null'))} : null,
    checkout:auto?.checkout ?? null,blocker,next:directions()};
}

export function continueTask(db: DatabaseSync, input: Continuation) {
  const id = input.task_id;
  return transaction(db, () => {
    const view = state(db,id);
    if (input.action === 'resume') {
      if (view.next.kind === 'resume') {
        resolveTask(db, {task_id:id,action:'resume'}, true);
        return state(db,id);
      }
      return view;
    }
    if (input.action !== 'take_over_local' || view.blocker?.code === takeover) return view;
    if (view.next.kind !== 'take_over_local' || !view.step || !view.blocker)
      throw new Fault('invalid_transition','Local takeover requires a failed apply_patch step with a recorded checkout.');
    const step = String(view.step.id);
    const failure = view.blocker;
    const changed = db.prepare(`UPDATE automation SET status='blocked', blocker=? WHERE task_id=? AND status='failed' AND owner IS NULL`).run(
      JSON.stringify({code:takeover,message:'Waiting for manual correction of the patch in the task checkout.',failure}),id);
    if (!changed.changes) throw new Fault('invalid_transition','The task state changed. Inspect it again.');
    db.prepare("UPDATE steps SET status='pending' WHERE task_id=? AND id=? AND status='claimed'").run(id,step);
    db.prepare(`INSERT INTO events(id,task_id,step_id,input_hash,category,summary,evidence,result) VALUES(?,?,?,?,'decision',?,?, '{}')`).run(
      randomUUID(),id,step,fingerprint(input),`Manual takeover of failed patch (${failure.code}).`,JSON.stringify([failure.message]));
    return state(db,id);
  }, input.action !== 'inspect');
}

export function recordContinuationProgress(db: DatabaseSync, input: Progress) {
  return transaction(db, () => {
    const auto = automationView(db,input.task_id);
    if (!auto) return recordProgress(db,input,true);
    // Allow an exact replay of a successful takeover acknowledgement after the worker advances.
    const prior = db.prepare('SELECT input_hash,result FROM events WHERE task_id=? AND idempotency_key=?').get(input.task_id,input.idempotency_key);
    if (prior && JSON.parse(String(prior.result)).manual_takeover === true) return recordProgress(db,input,true);
    const view = state(db,input.task_id);
    if (view.next.kind !== 'record_progress' || auto.blocker?.code !== takeover || view.step?.id !== input.step_id ||
        input.action !== 'complete_local' || input.category !== 'verified' || !input.evidence.length)
      throw new Fault('automation_managed','Complete the pending manual takeover step with verified evidence, or use continue_task for directions.');
    const result = {...recordProgress(db,input,true),manual_takeover:true};
    db.prepare('UPDATE events SET result=? WHERE id=?').run(JSON.stringify(result),result.event_id);
    db.prepare("UPDATE automation SET status='queued',blocker=NULL WHERE task_id=?").run(input.task_id);
    return result;
  });
}
