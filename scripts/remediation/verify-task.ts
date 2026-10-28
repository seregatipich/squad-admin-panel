/**
 * Deterministic verifier of one remediation subtask: runs gates 1–11 of plan.md section 3.5 on
 * the diff between a base and a head commit and writes the result file that
 * `state.ts verify <id> --result <file>` stores in `evidence.verify`. An executor's own "done"
 * never counts; this result and the orchestrator's re-check do. Gate 12 (CI on the promoted sha)
 * is recorded by the orchestrator, not here. How to run it: docs/development/testing.md
 * ("Remediation verify-task").
 *
 *   pnpm exec tsx scripts/remediation/verify-task.ts <taskId> [--base <ref>] [--head <ref>]
 *     [--out <file>] [--tasks <tasks.json>]
 *
 * Run it from the checkout of the change: `--head` (default `HEAD`) must be that checkout's
 * `HEAD` and its tracked files must be clean, because gates 4, 5, 7, 8 and 9 run commands in the
 * working tree. The base is the merge base of `--base` (default `origin/dev`) and the head.
 * Every gate runs even after an earlier one failed, so the result shows everything at once; a
 * gate that throws (a base tree that cannot be installed, an unreadable report) counts as failed.
 *
 * Exit status: 0 every gate passed or is not applicable, 1 a gate failed, 2 usage error.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  type CommandRunner,
  type Gate,
  type GateContext,
  type GateResult,
  git,
  listChanges,
  runCommand,
  type TaskSpec,
  TOOL_ROOT,
  trimOutput,
} from './gates/context.ts';
import { diffBudgetGate } from './gates/diff-budget.ts';
import { diffCoverageGate } from './gates/diff-coverage.ts';
import { failBeforePassAfterGate } from './gates/fail-before-pass-after.ts';
import { flakeGate } from './gates/flake.ts';
import { mutationGate } from './gates/mutation.ts';
import { protectedPathsGate } from './gates/protected-paths.ts';
import { ratchetGate } from './gates/ratchet.ts';
import { scopeGate } from './gates/scope.ts';
import { secretsGate } from './gates/secrets.ts';
import { staticChecksGate } from './gates/static-checks.ts';
import { testIntegrityGate } from './gates/test-integrity.ts';

/** Gates 1–11 in plan order. */
const GATES: readonly Gate[] = [
  scopeGate,
  protectedPathsGate,
  testIntegrityGate,
  failBeforePassAfterGate,
  flakeGate,
  diffBudgetGate,
  staticChecksGate,
  ratchetGate,
  diffCoverageGate,
  mutationGate,
  secretsGate,
];

/** The result file; `state.ts verify --result` keeps it whole in `evidence.verify`. */
export interface VerifyResult {
  taskId: string;
  /** Merge base the change was measured against (full sha). */
  base: string;
  head: string;
  passed: boolean;
  durationMs: number;
  gates: GateResult[];
}

/** Raised for bad arguments or a checkout the gates cannot run in; the CLI exits 2. */
class UsageError extends Error {
  override readonly name = 'UsageError';
}

const DEFAULT_TASKS_FILE = path.join(TOOL_ROOT, 'docs/development/remediation/tasks.json');

/** Reads the task entry `taskId` from a `tasks.json` file. */
function loadTask(tasksFile: string, taskId: string): TaskSpec {
  const state = JSON.parse(readFileSync(tasksFile, 'utf8')) as { tasks?: TaskSpec[] };
  const task = state.tasks?.find((entry) => entry.id === taskId);
  if (!task) throw new UsageError(`unknown task ${taskId} in ${tasksFile}`);
  return task;
}

/** Runs one gate; an exception becomes a failed result carrying its message. */
function runGate(gate: Gate, context: GateContext): GateResult {
  try {
    return gate.run(context);
  } catch (error) {
    return {
      id: gate.id,
      name: gate.name,
      status: 'fail',
      output: trimOutput(error instanceof Error ? (error.stack ?? error.message) : String(error)),
    };
  }
}

function resolveSha(root: string, ref: string): string {
  try {
    return git(root, ['rev-parse', '--verify', `${ref}^{commit}`]);
  } catch {
    throw new UsageError(`cannot resolve ${ref}`);
  }
}

/**
 * Runs the gates on `root` (any directory inside the checkout of the change).
 *
 * @param options.runner - Command runner the gates use; tests pass a stub.
 * @param options.gates - Gates to run; defaults to {@link GATES}.
 * @throws UsageError when a ref does not resolve, `head` is not the checkout's `HEAD`, or a
 *   tracked file has uncommitted changes.
 */
export function verifyTask(options: {
  root: string;
  task: TaskSpec;
  baseRef: string;
  headRef: string;
  runner?: CommandRunner;
  gates?: readonly Gate[];
}): VerifyResult {
  const started = Date.now();
  const root = git(options.root, ['rev-parse', '--show-toplevel']);
  const head = resolveSha(root, options.headRef);
  if (head !== resolveSha(root, 'HEAD')) {
    throw new UsageError(`--head ${options.headRef} is not checked out in ${root}`);
  }
  if (git(root, ['status', '--porcelain', '--untracked-files=no']) !== '') {
    throw new UsageError(`${root} has uncommitted changes to tracked files`);
  }
  const base = git(root, ['merge-base', resolveSha(root, options.baseRef), head]);
  const context: GateContext = {
    root,
    toolRoot: TOOL_ROOT,
    task: options.task,
    base,
    head,
    changes: listChanges(root, base, head),
    run: options.runner ?? runCommand,
  };
  const gates = (options.gates ?? GATES).map((gate) => runGate(gate, context));
  return {
    taskId: options.task.id,
    base,
    head,
    passed: gates.every((gate) => gate.status !== 'fail'),
    durationMs: Date.now() - started,
    gates,
  };
}

const USAGE =
  'usage: verify-task.ts <taskId> [--base <ref>] [--head <ref>] [--out <file>] [--tasks <tasks.json>]';

/** Removes the throwaway containers this run created; a missing one is not an error. */
function removeContainers(names: readonly string[]): void {
  if (names.length > 0) spawnSync('docker', ['rm', '-f', ...names], { stdio: 'ignore' });
}

/** Whether a process with this pid exists (`EPERM`: it exists but belongs to another user). */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Removes the pairs of verify runs that were killed before their `finally` (signal, wrapper
 * timeout): the gates run in `spawnSync`, so no signal handler could clean up, and their names
 * carry the pid of a process that no longer exists. Assumes every verify run shares this PID
 * namespace (the stand host runs them unsandboxed); a run in another one would look dead.
 */
function removeOrphanedPairs(): void {
  const listed = spawnSync('docker', ['ps', '-a', '--format', '{{.Names}}'], { encoding: 'utf8' });
  const orphans = (listed.stdout ?? '').split('\n').filter((name) => {
    const pid = /^(?:pg|rd)-verify-(\d{1,7})-[0-9a-f]{6}-/.exec(name)?.[1];
    return pid !== undefined && !processExists(Number(pid));
  });
  removeContainers(orphans);
}

/**
 * CLI entry; returns the exit status. Gates 4, 5 and 9 run DB-backed tests, so a run without
 * `DATABASE_URL` first gets the capped throwaway Postgres and Redis of
 * `scripts/throwaway-test-db.sh` under the prefix `verify-<pid>-<6 hex>`, removed when the gates
 * are done; the prefix keeps two runs on one worktree apart (D-016), even across PID namespaces,
 * and a pair whose pid is gone is removed first. Exit 1, with the script's stderr, when they
 * cannot be set up.
 */
function main(argv: string[], cwd = process.cwd()): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: 'string', default: 'origin/dev' },
      head: { type: 'string', default: 'HEAD' },
      out: { type: 'string' },
      tasks: { type: 'string', default: DEFAULT_TASKS_FILE },
    },
  });
  const [taskId] = positionals;
  if (!taskId || positionals.length > 1) throw new UsageError(USAGE);
  const task = loadTask(values.tasks, taskId);
  let containers: string[] = [];
  if (!process.env.DATABASE_URL) {
    removeOrphanedPairs();
    const prefix = `verify-${process.pid}-${randomBytes(3).toString('hex')}`;
    const script = spawnSync(
      'bash',
      [path.join(TOOL_ROOT, 'scripts/throwaway-test-db.sh'), prefix],
      { cwd, encoding: 'utf8' },
    );
    containers = (/provisioning throwaway (\S+) and (\S+)/.exec(script.stderr) ?? []).slice(1);
    if (script.status !== 0) {
      removeContainers(containers);
      console.error(script.stderr);
      return 1;
    }
    for (const [, name, value] of script.stdout.matchAll(/^export (\w+)=(.*)$/gm)) {
      process.env[name as string] = value;
    }
    process.env.APP_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
    console.error(script.stderr.trim());
  }
  let result: VerifyResult;
  try {
    result = verifyTask({ root: cwd, task, baseRef: values.base, headRef: values.head });
  } finally {
    removeContainers(containers);
  }
  const out = values.out ?? path.join(tmpdir(), 'remediation-verify', `${taskId}.json`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  console.error(`verify-task ${taskId}: ${result.passed ? 'passed' : 'FAILED'}; result in ${out}`);
  return result.passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    const usage =
      error instanceof UsageError ||
      (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
    console.error((error as Error).message);
    process.exitCode = usage ? 2 : 1;
  }
}
