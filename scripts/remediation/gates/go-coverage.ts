/**
 * Diff coverage of the Go bridge for gate 9: `go test -coverprofile` over the packages of the
 * changed files, then every profile block that never ran and spans a changed line marks those
 * lines uncovered. Go profiles have no separate branch records; each branch body is its own
 * block, so an untaken branch shows up as an uncovered line.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type CommandLog,
  type CoverageGap,
  changedLines,
  type GateContext,
  runLogged,
} from './context.ts';

const BRIDGE_DIR = 'apps/bridge';
const BLOCK = /^(.+\.go):(\d+)\.\d+,(\d+)\.\d+ \d+ (\d+)$/;

/** A non-test Go source file of the bridge module. */
export function isBridgeSource(file: string): boolean {
  return file.startsWith(`${BRIDGE_DIR}/`) && file.endsWith('.go') && !file.endsWith('_test.go');
}

/**
 * Parses a Go cover profile into blocks per repo-relative file; a block reported by several
 * packages keeps its highest count.
 */
function parseProfile(profile: string, modulePath: string): Map<string, Map<string, number>> {
  const files = new Map<string, Map<string, number>>();
  for (const line of profile.split('\n')) {
    const match = BLOCK.exec(line.trim());
    if (!match?.[1]?.startsWith(`${modulePath}/`)) continue;
    const file = `${BRIDGE_DIR}/${match[1].slice(modulePath.length + 1)}`;
    const blocks = files.get(file) ?? new Map<string, number>();
    const key = `${match[2]}-${match[3]}`;
    blocks.set(key, Math.max(blocks.get(key) ?? 0, Number(match[4])));
    files.set(file, blocks);
  }
  return files;
}

function uncoveredLines(blocks: Map<string, number>, changed: ReadonlySet<number>): number[] {
  const lines = new Set<number>();
  for (const [key, count] of blocks) {
    if (count > 0) continue;
    const [start = 0, end = 0] = key.split('-').map(Number);
    for (let line = start; line <= end; line += 1) if (changed.has(line)) lines.add(line);
  }
  return [...lines].sort((a, b) => a - b);
}

/** Coverage gaps of the changed bridge files (repo-relative paths under `apps/bridge`). */
export function goCoverageGaps(
  context: GateContext,
  log: CommandLog[],
  files: readonly string[],
): CoverageGap[] {
  const bridge = path.join(context.root, BRIDGE_DIR);
  const modulePath =
    /^module\s+(\S+)/m.exec(readFileSync(path.join(bridge, 'go.mod'), 'utf8'))?.[1] ?? '';
  const packages = [
    ...new Set(
      files.map((file) => `./${path.posix.relative(BRIDGE_DIR, path.posix.dirname(file)) || '.'}`),
    ),
  ];
  const reports = mkdtempSync(path.join(tmpdir(), 'verify-task-go-coverage-'));
  try {
    const profileFile = path.join(reports, 'cover.out');
    const argv = ['go', 'test', '-count=1', `-coverprofile=${profileFile}`, ...packages];
    const result = runLogged(context, log, argv, bridge);
    if (result.status !== 0 || !existsSync(profileFile)) {
      const reason = `go test exited ${result.status}`;
      return files.map((file) => ({ file, lines: [], branches: [], reason }));
    }
    const profile = parseProfile(readFileSync(profileFile, 'utf8'), modulePath);
    return files.map((file) => {
      const blocks = profile.get(file);
      if (!blocks)
        return { file, lines: [], branches: [], reason: 'no coverage data for the file' };
      const changed = new Set(changedLines(context.root, context.base, context.head, file));
      return { file, lines: uncoveredLines(blocks, changed), branches: [] };
    });
  } finally {
    rmSync(reports, { recursive: true, force: true });
  }
}
