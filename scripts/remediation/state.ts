/**
 * State CLI of the remediation programme (plan.md sections 3.2 and 3.3, milestones H01 and H02).
 *
 * `docs/development/remediation/tasks.json` holds every milestone and subtask; this module is the only
 * writer of their `status` and `evidence`. Every command loads the file, checks it against
 * `tasks.schema.json` and the referential rules of {@link checkState}, applies one transition and
 * writes the file atomically (temporary file + rename), so a crash never leaves a half-written state.
 * The written JSON is formatted by the repository's Biome, so it needs `pnpm install` first.
 *
 * State machine: `todo|briefed → in_progress → verifying → in_review → merged → done`, with
 * `changes_requested` (at most two review rounds, the third escalates), `escalated` and `blocked`
 * as side exits that return through `start`. `done` needs a passed verify record, an approved
 * review, a merge sha and a CI run id.
 *
 * Usage: `node scripts/remediation/state.ts <command> [args]` (Node 26 strips the types natively);
 * run without arguments for the command list. Exit codes: 0 success, 1 trace found uncovered
 * finding ids or the state file is invalid, 2 illegal transition or bad usage.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { type JsonSchema, validateJsonSchema } from './json-schema.ts';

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

/** A review decision: approve, or request changes with the reviewer's text. */
export type ReviewDecision = { approve: true } | { changes: string };

/** Raised for a transition the state machine forbids; the CLI exits 2 with its message. */
export class TransitionError extends Error {
  override readonly name = 'TransitionError';
}

class UsageError extends Error {
  override readonly name = 'UsageError';
}

const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REMEDIATION_DIR = path.join(REPOSITORY_ROOT, 'docs/development/remediation');
const BIOME = path.join(REPOSITORY_ROOT, 'node_modules/.bin/biome');
const DEFAULT_TASKS_FILE = path.join(REMEDIATION_DIR, 'tasks.json');
const DEFAULT_FINDINGS_FILE = path.join(REMEDIATION_DIR, 'findings.md');
const SCHEMA_FILE = path.join(REMEDIATION_DIR, 'tasks.schema.json');

const MAX_CHANGE_REQUESTS = 2;
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const FINDING_ID = /^(A-[A-Z]+-\d+[a-z]?|K-[A-Z]+(?:-\d+)?|#\d+)$/;
const SHA = /^[0-9a-f]{7,40}$/;
const CI_RUN = /^\d+$/;

/** Clones the state, finds task `id` and lets `change` mutate the clone; inputs are never mutated. */
function withTask(file: StateFile, id: string, change: (task: Task) => void): StateFile {
  const next = structuredClone(file);
  const task = next.tasks.find((entry) => entry.id === id);
  if (!task) throw new TransitionError(`unknown task ${id}`);
  change(task);
  return next;
}

function requireStatus(task: Task, action: string, allowed: TaskStatus[]): void {
  if (!allowed.includes(task.status))
    throw new TransitionError(`cannot ${action} from ${task.status}`);
}

/**
 * Starts an executor session: `todo|briefed|changes_requested|escalated|blocked → in_progress`.
 * Increments `sessions`.
 */
export function startTask(file: StateFile, id: string): StateFile {
  return withTask(file, id, (task) => {
    requireStatus(task, `start ${id}`, [
      'todo',
      'briefed',
      'changes_requested',
      'escalated',
      'blocked',
    ]);
    task.status = 'in_progress';
    task.sessions += 1;
  });
}

/** Hands the work to the verifier: `in_progress → verifying`. */
export function submitTask(file: StateFile, id: string): StateFile {
  return withTask(file, id, (task) => {
    requireStatus(task, `submit ${id}`, ['in_progress']);
    task.status = 'verifying';
  });
}

/**
 * Records a verify-task result: `verifying → in_review` when `passed` is true, otherwise back to
 * `in_progress` with `attempts` incremented.
 *
 * @param result - Parsed verify output; must be an object with a boolean `passed`.
 */
export function recordVerify(file: StateFile, id: string, result: unknown): StateFile {
  return withTask(file, id, (task) => {
    requireStatus(task, `verify ${id}`, ['verifying']);
    const record = result as VerifyRecord | null;
    if (typeof record !== 'object' || record === null || typeof record.passed !== 'boolean') {
      throw new TransitionError('verify result must be an object with a boolean "passed"');
    }
    task.evidence.verify = record;
    if (record.passed) {
      task.status = 'in_review';
      return;
    }
    task.status = 'in_progress';
    task.attempts += 1;
  });
}

/**
 * Records a review on an `in_review` task. Approval marks the task ready to merge (status stays
 * `in_review`); a change request moves it to `changes_requested`, and the third one escalates.
 */
export function recordReview(file: StateFile, id: string, decision: ReviewDecision): StateFile {
  return withTask(file, id, (task) => {
    requireStatus(task, `review ${id}`, ['in_review']);
    const previous = task.evidence.review ?? { approved: false, rounds: 0, findings: [] };
    if ('approve' in decision) {
      task.evidence.review = { ...previous, approved: true };
      return;
    }
    const text = decision.changes.trim();
    if (!text) throw new TransitionError('change request needs a non-empty text');
    const rounds = previous.rounds + 1;
    task.evidence.review = { approved: false, rounds, findings: [...previous.findings, text] };
    task.status = rounds > MAX_CHANGE_REQUESTS ? 'escalated' : 'changes_requested';
  });
}

/** Records the merge into `dev`: `in_review` with an approved review `→ merged`. */
export function markMerged(file: StateFile, id: string, sha: string): StateFile {
  return withTask(file, id, (task) => {
    requireStatus(task, `mark ${id} merged`, ['in_review']);
    if (task.evidence.review?.approved !== true) {
      throw new TransitionError(`cannot mark ${id} merged without an approved review`);
    }
    if (!SHA.test(sha)) throw new TransitionError('merge sha must be 7 to 40 hex characters');
    task.evidence.merge_sha = sha;
    task.status = 'merged';
  });
}

/**
 * Closes a task: `merged → done`, only with a passed verify record, an approved review, a merge
 * sha and the id of the green `ci` run.
 */
export function markDone(file: StateFile, id: string, ciRun: string): StateFile {
  return withTask(file, id, (task) => {
    requireStatus(task, `mark ${id} done`, ['merged']);
    const { evidence } = task;
    if (evidence.verify?.passed !== true) {
      throw new TransitionError(`cannot mark ${id} done without a passed verify record`);
    }
    if (evidence.review?.approved !== true) {
      throw new TransitionError(`cannot mark ${id} done without an approved review`);
    }
    if (!evidence.merge_sha)
      throw new TransitionError(`cannot mark ${id} done without a merge sha`);
    if (!CI_RUN.test(ciRun)) throw new TransitionError('ci run id must be digits');
    evidence.ci_run = ciRun;
    task.status = 'done';
  });
}

/** Parks a task on an owner-only cause (plan.md section 7.3); the reason goes into `notes`. */
export function blockTask(file: StateFile, id: string, reason: string): StateFile {
  return withTask(file, id, (task) => {
    requireStatus(task, `block ${id}`, [
      'todo',
      'briefed',
      'in_progress',
      'verifying',
      'in_review',
      'changes_requested',
      'merged',
      'escalated',
      'blocked',
    ]);
    const text = reason.trim();
    if (!text) throw new TransitionError('block needs a non-empty reason');
    task.status = 'blocked';
    task.notes.push(`blocked: ${text}`);
  });
}

/**
 * Appends an open discovery with the next `D-NNN` id.
 *
 * @param date - ISO date (`YYYY-MM-DD`) recorded with the discovery.
 */
export function addDiscovery(
  file: StateFile,
  discovery: { severity: string; where: string; text: string },
  date: string,
): StateFile {
  if (!SEVERITIES.includes(discovery.severity)) {
    throw new TransitionError(`severity must be one of ${SEVERITIES.join(', ')}`);
  }
  const where = discovery.where.trim();
  const text = discovery.text.trim();
  if (!where || !text) throw new TransitionError('discovery needs a non-empty --where and --text');
  const highest = Math.max(0, ...file.discoveries.map((entry) => Number(entry.id.slice(2))));
  const id = `D-${String(highest + 1).padStart(3, '0')}`;
  const next = structuredClone(file);
  next.discoveries.push({ id, severity: discovery.severity, where, text, date, status: 'open' });
  return next;
}

/** First `todo` task, in file order, whose dependencies are all `done`. */
export function nextTask(file: StateFile): Task | undefined {
  const statusById = new Map(file.tasks.map((task) => [task.id, task.status]));
  return file.tasks.find(
    (task) =>
      task.status === 'todo' &&
      task.depends_on.every((dependency) => statusById.get(dependency) === 'done'),
  );
}

/**
 * Extracts finding ids from the findings catalogue: the first cell of each Markdown table row,
 * split on commas, keeping `A-*`, `K-*` and `#NNN` ids (`| #171, #181 |` yields both issues).
 */
export function parseFindingIds(markdown: string): string[] {
  const ids = new Set<string>();
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|')) continue;
    const firstCell = line.split('|')[1] ?? '';
    for (const candidate of firstCell.split(',')) {
      const id = candidate.trim();
      if (FINDING_ID.test(id)) ids.add(id);
    }
  }
  return [...ids];
}

/** Returns the finding ids that no task lists in its `sources`. */
export function traceFindings(file: StateFile, findingIds: string[]): string[] {
  const covered = new Set(file.tasks.flatMap((task) => task.sources));
  return findingIds.filter((id) => !covered.has(id));
}

/**
 * Referential checks the schema cannot express: unique ids, dependencies and parents that exist,
 * and no dependency cycle (so `next` can always make progress).
 *
 * @returns One message per problem; empty when the state is consistent.
 */
export function checkState(file: StateFile): string[] {
  const errors: string[] = [];
  const byId = new Map<string, Task>();
  for (const task of file.tasks) {
    if (byId.has(task.id)) errors.push(`duplicate task id ${task.id}`);
    byId.set(task.id, task);
  }
  for (const task of file.tasks) {
    for (const dependency of task.depends_on) {
      if (!byId.has(dependency)) errors.push(`${task.id} depends on unknown task ${dependency}`);
    }
    if (task.parent !== null && !byId.has(task.parent))
      errors.push(`${task.id} has unknown parent ${task.parent}`);
  }
  const visiting = new Set<string>();
  const finished = new Set<string>();
  const cycles = new Set<string>();
  const visit = (id: string): void => {
    if (finished.has(id)) return;
    if (visiting.has(id)) {
      cycles.add(id);
      return;
    }
    visiting.add(id);
    for (const dependency of byId.get(id)?.depends_on ?? []) visit(dependency);
    visiting.delete(id);
    finished.add(id);
  };
  for (const id of byId.keys()) visit(id);
  for (const id of cycles) errors.push(`dependency cycle through ${id}`);
  return errors;
}

function validateState(file: StateFile, source: string): void {
  const schema = JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')) as JsonSchema;
  const errors = [...validateJsonSchema(schema, file), ...checkState(file)];
  if (errors.length > 0) throw new Error(`${source} is invalid:\n${errors.join('\n')}`);
}

function loadState(file: string): StateFile {
  const state = JSON.parse(readFileSync(file, 'utf8')) as StateFile;
  validateState(state, file);
  return state;
}

/**
 * Formats the state with the repository's Biome, so a committed `tasks.json` passes the Biome
 * pre-commit check (Biome collapses short arrays that `JSON.stringify` expands).
 *
 * @throws Error when Biome is missing (run `pnpm install`) or rejects the document.
 */
function formatState(state: StateFile): string {
  const result = spawnSync(BIOME, ['format', '--stdin-file-path', 'tasks.json'], {
    cwd: REPOSITORY_ROOT,
    input: JSON.stringify(state, null, 2),
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`biome format failed: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout;
}

/** Validates, then writes through a temporary file in the same directory and renames it over `file`. */
function saveState(file: string, state: StateFile): void {
  validateState(state, 'the new state');
  const content = formatState(state);
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  writeFileSync(temporary, content);
  renameSync(temporary, file);
}

const USAGE = `usage: node scripts/remediation/state.ts <command> [args] [--file tasks.json]
  list                                   every task: id, status, title
  next                                   first todo task whose dependencies are all done
  show <id>                              one task as JSON
  start <id>                             todo|briefed|changes_requested|escalated|blocked -> in_progress
  submit <id>                            in_progress -> verifying
  verify <id> --result <file.json>       verifying -> in_review (passed) or in_progress (failed)
  review <id> --approve | --changes <t>  in_review: approve, or request changes (third request escalates)
  merged <id> --sha <sha>                approved in_review -> merged
  done <id> --ci <runId>                 merged -> done (needs verify passed, review approved, merge sha)
  block <id> --reason <text>             any open status -> blocked
  discover --severity <s> --where <path> --text <t>   add discovery D-NNN
  trace [--findings findings.md]         every finding id appears in some task's sources`;

const OPTIONS = {
  file: { type: 'string' },
  findings: { type: 'string' },
  result: { type: 'string' },
  approve: { type: 'boolean' },
  changes: { type: 'string' },
  sha: { type: 'string' },
  ci: { type: 'string' },
  severity: { type: 'string' },
  where: { type: 'string' },
  text: { type: 'string' },
  reason: { type: 'string' },
} as const;

type Options = {
  [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string;
};

function required(value: string | undefined, command: string, option: string): string {
  if (value === undefined) throw new UsageError(`${command} needs --${option}`);
  return value;
}

function reviewDecision(options: Options): ReviewDecision {
  if (options.approve && options.changes === undefined) return { approve: true };
  if (!options.approve && options.changes !== undefined) return { changes: options.changes };
  throw new UsageError('review needs exactly one of --approve or --changes <text>');
}

function transition(command: string, state: StateFile, id: string, options: Options): StateFile {
  switch (command) {
    case 'start':
      return startTask(state, id);
    case 'submit':
      return submitTask(state, id);
    case 'verify':
      return recordVerify(
        state,
        id,
        JSON.parse(readFileSync(required(options.result, command, 'result'), 'utf8')),
      );
    case 'review':
      return recordReview(state, id, reviewDecision(options));
    case 'merged':
      return markMerged(state, id, required(options.sha, command, 'sha'));
    case 'done':
      return markDone(state, id, required(options.ci, command, 'ci'));
    case 'block':
      return blockTask(state, id, required(options.reason, command, 'reason'));
    default:
      throw new UsageError(`unknown command ${command}`);
  }
}

function findTask(state: StateFile, id: string): Task {
  const task = state.tasks.find((entry) => entry.id === id);
  if (!task) throw new TransitionError(`unknown task ${id}`);
  return task;
}

function run(argv: string[]): number {
  const { values: options, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
  });
  const [command, id] = positionals;
  if (!command) throw new UsageError('missing command');
  const tasksFile = options.file ?? DEFAULT_TASKS_FILE;
  const state = loadState(tasksFile);

  if (command === 'list') {
    for (const task of state.tasks)
      console.log(`${task.id.padEnd(6)} ${task.status.padEnd(17)} ${task.title}`);
    return 0;
  }
  if (command === 'next') {
    const task = nextTask(state);
    console.log(task ? `${task.id}  ${task.title}` : 'none');
    return 0;
  }
  if (command === 'trace') {
    const findingIds = parseFindingIds(
      readFileSync(options.findings ?? DEFAULT_FINDINGS_FILE, 'utf8'),
    );
    const missing = traceFindings(state, findingIds);
    if (missing.length > 0) {
      console.error(`finding ids with no task: ${missing.join(', ')}`);
      return 1;
    }
    console.log(
      `every finding id is covered (${findingIds.length} ids, ${state.tasks.length} tasks)`,
    );
    return 0;
  }
  if (command === 'discover') {
    const discovery = {
      severity: required(options.severity, command, 'severity'),
      where: required(options.where, command, 'where'),
      text: required(options.text, command, 'text'),
    };
    const next = addDiscovery(state, discovery, new Date().toISOString().slice(0, 10));
    saveState(tasksFile, next);
    console.log(next.discoveries.at(-1)?.id);
    return 0;
  }
  if (!id) throw new UsageError(`${command} needs a task id`);
  if (command === 'show') {
    console.log(JSON.stringify(findTask(state, id), null, 2));
    return 0;
  }
  const next = transition(command, state, id, options);
  saveState(tasksFile, next);
  console.log(`${id}: ${findTask(next, id).status}`);
  return 0;
}

function main(): void {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    if (error instanceof TransitionError) {
      console.error(error.message);
      process.exitCode = 2;
      return;
    }
    const usage =
      error instanceof UsageError ||
      (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
    console.error(usage ? `${(error as Error).message}\n${USAGE}` : (error as Error).message);
    process.exitCode = usage ? 2 : 1;
  }
}

const isEntryPoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) main();
