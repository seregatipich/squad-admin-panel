/**
 * Task model and transition primitives of the remediation state machine (plan.md section 3.3),
 * shared by `state.ts` (the CLI and the regular transitions) and `rollup.ts`, so neither imports
 * the other. `state.ts` re-exports every name, so callers keep importing from there.
 */

/** Lifecycle states of a task (plan.md section 3.3). */
export type TaskStatus =
  | 'todo'
  | 'briefed'
  | 'in_progress'
  | 'verifying'
  | 'in_review'
  | 'changes_requested'
  | 'merged'
  | 'done'
  | 'escalated'
  | 'blocked';

/** Reviewer verdicts so far: `rounds` counts change requests, `findings` keeps their text. */
export interface Review {
  approved: boolean;
  rounds: number;
  findings: string[];
}

/** Output of `verify-task.ts` (H03); only `passed` is interpreted here. */
export type VerifyRecord = { passed: boolean } & Record<string, unknown>;

/** One milestone or subtask; the shape is fixed by `tasks.schema.json`. */
export interface Task {
  id: string;
  title: string;
  stage: string;
  parent: string | null;
  depends_on: string[];
  risk: 'low' | 'medium' | 'high';
  executor: { model: string; effort: string };
  allowed_paths: string[];
  protected_exceptions: string[];
  diff_budget: { lines: number; files: number };
  /** Finding ids from findings.md (`A-*`, `K-*`, `#NNN`) this task closes. */
  sources: string[];
  status: TaskStatus;
  /** Failed verify cycles. */
  attempts: number;
  /** Executor sessions started. */
  sessions: number;
  evidence: {
    merge_sha: string | null;
    ci_run: string | null;
    verify: VerifyRecord | null;
    review: Review | null;
    commands: string[];
    outputs: string[];
  };
  notes: string[];
}

/** Something found during the run (plan.md section 7.1). */
export interface Discovery {
  id: string;
  severity: string;
  where: string;
  text: string;
  date: string;
  status: 'open' | 'closed';
}

/** The whole `tasks.json` document. */
export interface StateFile {
  version: 1;
  baseline: string;
  preflight: Record<string, unknown>;
  tasks: Task[];
  discoveries: Discovery[];
}

/** Raised for a transition the state machine forbids; the CLI exits 2 with its message. */
export class TransitionError extends Error {
  override readonly name = 'TransitionError';
}

/** A GitHub Actions run id, as `done`, `rollup` and the schema accept it. */
export const CI_RUN = /^\d+$/;

/** Clones the state, finds task `id` and lets `change` mutate the clone; inputs are never mutated. */
export function withTask(file: StateFile, id: string, change: (task: Task) => void): StateFile {
  const next = structuredClone(file);
  const task = next.tasks.find((entry) => entry.id === id);
  if (!task) throw new TransitionError(`unknown task ${id}`);
  change(task);
  return next;
}

/** Throws a {@link TransitionError} naming `action` unless `task` is in one of `allowed`. */
export function requireStatus(task: Task, action: string, allowed: TaskStatus[]): void {
  if (!allowed.includes(task.status))
    throw new TransitionError(`cannot ${action} from ${task.status}`);
}
