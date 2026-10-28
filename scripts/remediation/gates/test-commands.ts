/**
 * How the verifier runs one test file, and the temporary base tree gate 4 runs new tests in.
 *
 * Runner by path: a top-level `scripts/*.test.ts` runs under `tsx --test` from the tree root; a
 * `*_test.go` under `apps/bridge` runs `go test` for its package, limited to the file's `Test*`
 * functions; any other test file inside a workspace package (nearest `package.json`) runs with
 * that package's Vitest (`vitest run <file>` from the package directory, which is what
 * `pnpm --filter <pkg> exec vitest run <file>` does, minus the dependency on a pnpm workspace).
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import {
  type CommandLog,
  type CommandResult,
  type GateContext,
  git,
  isTestFile,
  packageDirOf,
  runLogged,
} from './context.ts';

/** Where and how to run one test file. */
interface TestCommand {
  argv: string[];
  /** Repo-relative directory to run in. */
  cwd: string;
}

const BRIDGE_TEST = /^apps\/bridge\/(?:(.+)\/)?[^/]+_test\.go$/;

function goTestNames(source: string): string[] {
  return [...source.matchAll(/^func (Test\w+)\s*\(/gm)].map((match) => match[1] ?? '');
}

/**
 * The command that runs `file` (repo-relative) in the tree at `treeRoot`.
 *
 * @param source - The file's content, needed for Go to select its tests by name.
 * @returns `undefined` when no runner applies (the caller reports that as a failure).
 */
export function testCommand(
  context: GateContext,
  treeRoot: string,
  file: string,
  source: string,
): TestCommand | undefined {
  if (/^scripts\/[^/]+\.test\.ts$/.test(file)) {
    return {
      argv: [path.join(context.toolRoot, 'node_modules/.bin/tsx'), '--test', file],
      cwd: '.',
    };
  }
  const bridge = BRIDGE_TEST.exec(file);
  if (bridge) {
    const names = goTestNames(source).join('|');
    const pattern = names ? `^(${names})$` : '^$';
    return {
      argv: ['go', 'test', '-count=1', '-run', pattern, `./${bridge[1] ?? '.'}`],
      cwd: 'apps/bridge',
    };
  }
  const packageDir = packageDirOf(context.root, file);
  if (!packageDir) return undefined;
  return {
    argv: [
      path.join(treeRoot, packageDir, 'node_modules/.bin/vitest'),
      'run',
      path.posix.relative(packageDir, file),
    ],
    cwd: packageDir,
  };
}

/** The `Test Files` line of the summary every finished Vitest run prints, failed or not. */
const VITEST_SUMMARY = /\bTest Files\s+\d+/;

/**
 * Whether a Vitest run ended unfinished: exit 0 without the summary. When something Vitest's main
 * process awaits never settles and nothing else keeps the event loop alive, Node exits 0 before
 * the summary is printed (D-013), so the run measured nothing and must not count as a pass. The
 * output is matched without colour codes; other runners (`tsx --test`, `go test`) are never
 * unfinished in this sense.
 */
export function vitestRunUnfinished(argv: readonly string[], result: CommandResult): boolean {
  return (
    path.basename(argv[0] ?? '') === 'vitest' &&
    result.status === 0 &&
    !VITEST_SUMMARY.test(stripVTControlCharacters(result.output))
  );
}

/** Runs one test file in `treeRoot` through the context's runner, logging the command. */
export function runTestFile(
  context: GateContext,
  log: CommandLog[],
  treeRoot: string,
  command: TestCommand,
): CommandResult {
  return runLogged(context, log, command.argv, path.join(treeRoot, command.cwd));
}

/**
 * Creates a detached worktree of `context.base` in the OS temp directory, installs its
 * dependencies offline from the pnpm store when the checkout itself is installed, and copies the
 * given head files into it. Never uses `git stash`; the caller must call `remove()`.
 */
export function createBaseTree(
  context: GateContext,
  log: CommandLog[],
  headFiles: readonly string[],
): { dir: string; remove: () => void } {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'verify-task-base-')), 'tree');
  git(context.root, ['worktree', 'add', '--detach', '--quiet', dir, context.base]);
  const remove = () => {
    try {
      git(context.root, ['worktree', 'remove', '--force', dir]);
    } finally {
      rmSync(path.dirname(dir), { recursive: true, force: true });
      git(context.root, ['worktree', 'prune']);
    }
  };
  try {
    installDependencies(context, log, dir);
    for (const file of headFiles) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      copyFileSync(path.join(context.root, file), path.join(dir, file));
    }
  } catch (error) {
    remove();
    throw error;
  }
  return { dir, remove };
}

function installDependencies(context: GateContext, log: CommandLog[], dir: string): void {
  if (!existsSync(path.join(context.root, 'node_modules'))) return;
  if (!existsSync(path.join(dir, 'pnpm-lock.yaml'))) return;
  const install = (mode: string) =>
    runLogged(
      context,
      log,
      ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', mode],
      dir,
    );
  if (install('--offline').status === 0) return;
  const online = install('--prefer-offline');
  if (online.status !== 0)
    throw new Error(`pnpm install of the base tree failed:\n${online.output}`);
}

/** Test files the change adds (gates 4 and 5 run exactly these). */
export function newTestFiles(context: GateContext): string[] {
  return context.changes
    .filter((change) => change.status === 'A' && isTestFile(change.path))
    .map((change) => change.path);
}
