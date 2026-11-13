/**
 * Shared types and plumbing of the remediation verification gates (plan.md section 3.5).
 *
 * Every gate is a {@link Gate}: a pure function of a {@link GateContext} that returns one
 * {@link GateResult}. Commands go through the context's {@link CommandRunner}, so tests replace
 * expensive ones (typecheck, Stryker) with a stub. Every child process this module starts runs
 * without the inherited `GIT_*` variables: git exports `GIT_DIR` and friends to hook processes
 * (the pre-push hook runs the verifier's own tests), and a child that inherits them would act on
 * the repository being pushed instead of the one it was pointed at.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Root of the repository that holds the verifier and its tool binaries (tsx, the ratchet). */
export const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Longest `output` kept in a gate result; longer output keeps its tail, where errors are. */
const OUTPUT_LIMIT = 2000;

export type GateStatus = 'pass' | 'fail' | 'not_applicable';

/** One gate's verdict, as stored in `evidence.verify.gates` of `tasks.json`. */
export interface GateResult {
  id: number;
  name: string;
  status: GateStatus;
  /** Every command the gate ran, one per line. */
  command?: string;
  /** Their combined output, trimmed to {@link OUTPUT_LIMIT} characters. */
  output?: string;
  details?: Record<string, unknown>;
}

/** Exit status and interleaved stdout and stderr of a finished command. */
export interface CommandResult {
  /** Process exit status; 127 when the binary could not be started, 124 on timeout. */
  status: number;
  output: string;
}

export interface CommandOptions {
  cwd: string;
  /** Defaults to 20 minutes. */
  timeoutMs?: number;
}

/** Runs `argv` to completion; injectable so tests can stub expensive commands. */
export type CommandRunner = (argv: readonly string[], options: CommandOptions) => CommandResult;

/** The fields of a `tasks.json` entry the gates read. */
export interface TaskSpec {
  id: string;
  allowed_paths: string[];
  protected_exceptions: string[];
  diff_budget: { lines: number; files: number };
  /** The orchestrator's recorded decisions; gate 4 reads a `characterization: <reason>` note. */
  notes?: string[];
}

/** One path of `git diff --name-status --no-renames`: A(dded), M(odified), D(eleted), T(ype). */
export interface FileChange {
  status: string;
  path: string;
}

export interface GateContext {
  /** Top level of the checkout whose `HEAD` is {@link head}; its tracked files are clean. */
  root: string;
  toolRoot: string;
  task: TaskSpec;
  /** Full sha of the merge base the change is measured against. */
  base: string;
  /** Full sha of the change. */
  head: string;
  changes: FileChange[];
  run: CommandRunner;
}

export interface Gate {
  id: number;
  name: string;
  run(context: GateContext): GateResult;
}

/**
 * `process.env` without the `GIT_*` variables (see the module comment) and without
 * `NODE_TEST_CONTEXT`, which `node --test` sets for its children and which makes a nested
 * `tsx --test` skip every test file instead of running it.
 */
function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('GIT_') && key !== 'NODE_TEST_CONTEXT',
    ),
  );
}

/** The default {@link CommandRunner}: `spawnSync` with a clean environment and merged output. */
export const runCommand: CommandRunner = (argv, options) => {
  const [command = '', ...args] = argv;
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: cleanEnv(),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: options.timeoutMs ?? 20 * 60_000,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.error) {
    const timedOut = (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT';
    return { status: timedOut ? 124 : 127, output: `${output}${result.error.message}` };
  }
  return { status: result.status ?? 1, output };
};

/** Runs git in `cwd` with a clean environment and returns trimmed stdout; throws on failure. */
export function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: cleanEnv(),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Content of `file` at `sha`, or `undefined` when the file does not exist there. Uses
 * `git cat-file blob`, not `git show <sha>:<file>`: for a missing path with brackets
 * (`app/servers/[id]/x.test.tsx`), `git show` exits 0 with empty output (D-017).
 */
export function fileAt(root: string, sha: string, file: string): string | undefined {
  const result = spawnSync('git', ['cat-file', 'blob', `${sha}:${file}`], {
    cwd: root,
    env: cleanEnv(),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : undefined;
}

/** Every changed path between two commits; a rename shows as a deletion plus an addition. */
export function listChanges(root: string, base: string, head: string): FileChange[] {
  const output = git(root, ['diff', '--name-status', '--no-renames', base, head]);
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status = '', file = ''] = line.split('\t');
      return { status: status.charAt(0), path: file };
    });
}

/** Line numbers on the `head` side that the diff adds or modifies in `file`. */
export function changedLines(root: string, base: string, head: string, file: string): number[] {
  const diff = git(root, ['diff', '-U0', '--no-renames', base, head, '--', file]);
  const lines: number[] = [];
  for (const match of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let line = start; line < start + count; line += 1) lines.push(line);
  }
  return lines;
}

/** Collapses sorted line numbers into inclusive `[start, end]` ranges. */
export function toRanges(lines: readonly number[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const line of lines) {
    const last = ranges.at(-1);
    if (last && line === last[1] + 1) last[1] = line;
    else ranges.push([line, line]);
  }
  return ranges;
}

/** True when a repo-relative POSIX path matches one of the globs (`*`, `**`, `?`). */
export function matchesAnyGlob(file: string, globs: readonly string[]): boolean {
  return globs.some((glob) => globToRegExp(glob).test(file));
}

/**
 * Anchored RegExp for a glob over repo-relative POSIX paths. Only `**`, `*` and `?` are special;
 * every other character is literal, so Next.js route segments such as `[id]` and `(dashboard)`
 * match themselves (Node's `path.matchesGlob` reads `[id]` as a character class). Unlike
 * minimatch, `*` and `**` also match dot segments, so a markdown glob matches `.claude/CLAUDE.md`.
 */
function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob.charAt(index);
    if (char === '*' && glob.charAt(index + 1) === '*') {
      const followedBySlash = glob.charAt(index + 2) === '/';
      source += followedBySlash ? '(?:.*/)?' : '.*';
      index += followedBySlash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?|_test\.go)$/;
const TEST_SUPPORT = /(^|\/)(test|tests|__tests__|e2e|fixtures)\//;

/** A file that declares test cases: `*.test.*`, `*.spec.*` or Go `*_test.go`. */
export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

/** A test file or a helper that only tests use (anything under `test/`, `e2e/`, `fixtures/`). */
export function isTestCode(file: string): boolean {
  return isTestFile(file) || TEST_SUPPORT.test(file);
}

/**
 * Nearest directory above `file` (repo-relative) with a `package.json` in `root`, excluding the
 * root itself; `undefined` for a file outside any workspace package.
 */
export function packageDirOf(root: string, file: string): string | undefined {
  for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) {
    if (existsSync(path.join(root, dir, 'package.json'))) return dir;
  }
  return undefined;
}

/** Shell-like rendering of a command for the evidence record. */
function formatCommand(argv: readonly string[], cwd?: string): string {
  const quoted = argv.map((arg) => (/^[\w./:=@,^+-]+$/.test(arg) ? arg : `'${arg}'`)).join(' ');
  return cwd ? `(cd ${cwd} && ${quoted})` : quoted;
}

/** Keeps the last {@link OUTPUT_LIMIT} characters of trimmed `text`. */
export function trimOutput(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= OUTPUT_LIMIT) return trimmed;
  return `…${trimmed.slice(trimmed.length - OUTPUT_LIMIT + 1)}`;
}

/** Uncovered changed lines and branch start lines of one file (gate 9). */
export interface CoverageGap {
  file: string;
  lines: number[];
  branches: number[];
  /** Set when coverage could not be measured; the file then counts as uncovered. */
  reason?: string;
}

/** A command a gate ran, with its result, for {@link commandFields}. */
export interface CommandLog {
  command: string;
  result: CommandResult;
}

/** Runs `argv` through the context's runner and records it in `log`. */
export function runLogged(
  context: GateContext,
  log: CommandLog[],
  argv: readonly string[],
  cwd: string,
  timeoutMs?: number,
): CommandResult {
  const result = context.run(argv, { cwd, timeoutMs });
  const relative = path.relative(context.root, cwd);
  const shownCwd = relative.startsWith('..') ? cwd : relative || undefined;
  log.push({ command: formatCommand(argv, shownCwd), result });
  return result;
}

/** The `command` and trimmed `output` fields of a gate result built from its command log. */
export function commandFields(log: readonly CommandLog[]): Pick<GateResult, 'command' | 'output'> {
  if (log.length === 0) return {};
  return {
    command: log.map((entry) => entry.command).join('\n'),
    output: trimOutput(
      log
        .map((entry) => `$ ${entry.command}\n[exit ${entry.result.status}]\n${entry.result.output}`)
        .join('\n'),
    ),
  };
}
