/**
 * Closing transitions for tasks that never carry their own merge (plan.md section 7.2): a
 * milestone whose subtasks are all done (`rollup`) and a subtask whose work another done task
 * already did (`fold`). Pure like `markDone`: each returns a new state and throws
 * {@link TransitionError}; `state.ts` wires them into its CLI.
 */
import { CI_RUN, requireStatus, type StateFile, TransitionError, withTask } from './task-core.ts';

/**
 * Closes milestone `id` once every task whose `parent` is `id` is `done`. The milestone takes the
 * given CI run, the merge sha of its last child in file order, and a `rolled up from:` note.
 *
 * @throws TransitionError when `id` is unknown, already done or has no children, a child is not
 *   done, or `ciRun` is not digits.
 */
export function rollupTask(file: StateFile, id: string, ciRun: string): StateFile {
  return withTask(file, id, (task) => {
    if (task.status === 'done') throw new TransitionError(`cannot roll up ${id} from done`);
    if (!CI_RUN.test(ciRun)) throw new TransitionError('ci run id must be digits');
    const children = file.tasks.filter((entry) => entry.parent === id);
    const last = children.at(-1);
    if (!last) throw new TransitionError(`cannot roll up ${id}: ${id} has no subtasks`);
    const open = children.filter((child) => child.status !== 'done');
    if (open.length > 0) {
      const listed = open.map((child) => `${child.id} (${child.status})`).join(', ');
      throw new TransitionError(`cannot roll up ${id}: not done: ${listed}`);
    }
    task.evidence.ci_run = ciRun;
    task.evidence.merge_sha = last.evidence.merge_sha;
    task.notes.push(`rolled up from: ${children.map((child) => child.id).join(', ')}`);
    task.status = 'done';
  });
}

/**
 * Closes an open task (`todo`, `briefed` or `in_progress`) whose work the done task `intoId`
 * already did: it copies the target's merge sha and CI run and gains a `folded into` note.
 *
 * @throws TransitionError when either task is unknown, `intoId` equals `id` or is not done, or
 *   `id` is not open.
 */
export function foldTask(file: StateFile, id: string, intoId: string): StateFile {
  if (intoId === id) throw new TransitionError(`cannot fold ${id} into itself`);
  const target = file.tasks.find((entry) => entry.id === intoId);
  if (!target) throw new TransitionError(`unknown task ${intoId}`);
  return withTask(file, id, (task) => {
    requireStatus(task, `fold ${id}`, ['todo', 'briefed', 'in_progress']);
    if (target.status !== 'done')
      throw new TransitionError(`cannot fold ${id} into ${intoId}: ${intoId} is ${target.status}`);
    task.evidence.merge_sha = target.evidence.merge_sha;
    task.evidence.ci_run = target.evidence.ci_run;
    task.notes.push(`folded into ${intoId}`);
    task.status = 'done';
  });
}
