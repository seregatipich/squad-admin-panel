/**
 * Gate 9 (plan.md 3.5): every changed line and branch of production source is covered.
 *
 * TypeScript/JavaScript under `<package>/src/`: the package's Vitest runs the tests related to
 * the changed files (`vitest related`) with coverage restricted to those files and the package's
 * thresholds lifted (they would judge whole files, not the diff); the Istanbul
 * `coverage-final.json` is then intersected with the `git diff -U0` line ranges. A changed line is
 * uncovered when an unexecuted statement or the declaration of a never-called function spans it; a branch is uncovered when an untaken branch
 * path spans a changed line or starts at a changed decision line. Go files of `apps/bridge` are
 * judged by `go-coverage.ts`. Type-only files (`*.d.ts`, `types.ts`), generated sources and
 * migrations are skipped, as in the packages' own coverage config.
 *
 * A Vitest run can end unfinished with exit 0: when something its main process awaits never
 * settles and nothing else keeps the event loop alive, Node exits 0 before Vitest prints its
 * summary or writes the report (D-013: the test database of a 228-file `apps/api` run was
 * removed during its start-up, and the run exited 0 within 12 s). Such a run
 * measured nothing, so it is run once more; a second unfinished run fails the files with that
 * reason instead of the generic "without a coverage report".
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { GENERATED_FILES } from '../../quality/collect.ts';
import {
  type CommandLog,
  type CommandResult,
  type CoverageGap,
  changedLines,
  commandFields,
  type Gate,
  type GateContext,
  isTestCode,
  runLogged,
} from './context.ts';
import { goCoverageGaps, isBridgeSource } from './go-coverage.ts';

const SOURCE = /^(.+?)\/src\/.+\.(?:[cm]?[jt]sx?)$/;
const TYPE_ONLY = /(\.d\.ts|(^|\/)types\.ts)$/;
/**
 * Output of a Vitest run whose tests all passed, with no unhandled error, that failed only on
 * coverage thresholds, matched on the output stripped of colour codes (the CI runners get a
 * coloured summary; agent shells, where Vitest detects `AI_AGENT`, get plain text).
 */
const THRESHOLD_ONLY_FAILURE =
  /^(?![\s\S]*\b\d+ failed\b)(?![\s\S]*\bErrors\s+\d+ errors?\b)(?=[\s\S]*Test Files\s+\d+ passed)[\s\S]*ERROR: Coverage for \w+ \([\d.]+%\) does not meet/;
/** The `Test Files` line of the summary every finished Vitest run prints, failed or not. */
const RUN_SUMMARY = /\bTest Files\s+\d+/;
const UNFINISHED_REASON =
  'vitest exited 0 twice without finishing its run (no test summary, no coverage report): ' +
  'an await in its main process never settled, e.g. a test database removed during global setup';

interface Range {
  start: { line: number };
  end: { line: number };
}

interface IstanbulFile {
  statementMap: Record<string, Range>;
  s: Record<string, number>;
  fnMap: Record<string, { decl: Range }>;
  f: Record<string, number>;
  branchMap: Record<string, { loc: Range; locations: Range[] }>;
  b: Record<string, number[]>;
}

function linesIn(range: Range, changed: ReadonlySet<number>): number[] {
  const lines: number[] = [];
  for (let line = range.start.line; line <= range.end.line; line += 1) {
    if (changed.has(line)) lines.push(line);
  }
  return lines;
}

/** Changed lines and branches that `coverage` reports as never executed. */
function istanbulGaps(
  coverage: IstanbulFile,
  changed: ReadonlySet<number>,
): { lines: number[]; branches: number[] } {
  const lines = new Set<number>();
  for (const [id, range] of Object.entries(coverage.statementMap)) {
    if (coverage.s[id] === 0) for (const line of linesIn(range, changed)) lines.add(line);
  }
  for (const [id, fn] of Object.entries(coverage.fnMap)) {
    if (coverage.f[id] === 0) for (const line of linesIn(fn.decl, changed)) lines.add(line);
  }
  const branches = new Set<number>();
  for (const [id, branch] of Object.entries(coverage.branchMap)) {
    const decisionChanged = changed.has(branch.loc.start.line);
    branch.locations.forEach((location, index) => {
      if (coverage.b[id]?.[index] !== 0) return;
      if (decisionChanged || linesIn(location, changed).length > 0) {
        branches.add(location.start.line);
      }
    });
  }
  const sorted = (values: Set<number>) => [...values].sort((a, b) => a - b);
  return { lines: sorted(lines), branches: sorted(branches) };
}

/** Changed production source files per package directory. */
function sourcesByPackage(context: GateContext): Map<string, string[]> {
  const byPackage = new Map<string, string[]>();
  for (const change of context.changes) {
    const match = SOURCE.exec(change.path);
    if (change.status === 'D' || !match?.[1] || isTestCode(change.path)) continue;
    if (TYPE_ONLY.test(change.path) || change.path in GENERATED_FILES) continue;
    if (!existsSync(path.join(context.root, match[1], 'package.json'))) continue;
    const files = byPackage.get(match[1]) ?? [];
    files.push(change.path);
    byPackage.set(match[1], files);
  }
  return byPackage;
}

function vitestGaps(
  context: GateContext,
  log: CommandLog[],
  packageDir: string,
  files: readonly string[],
): CoverageGap[] {
  const reports = mkdtempSync(path.join(tmpdir(), 'verify-task-coverage-'));
  try {
    const relative = files.map((file) => path.posix.relative(packageDir, file));
    const argv = [
      path.join(context.root, packageDir, 'node_modules/.bin/vitest'),
      'related',
      '--run',
      ...relative,
      '--coverage.enabled',
      ...relative.map((file) => `--coverage.include=${file}`),
      '--coverage.reporter=json',
      `--coverage.reportsDirectory=${reports}`,
      ...['lines', 'functions', 'branches', 'statements'].map(
        (metric) => `--coverage.thresholds.${metric}=0`,
      ),
    ];
    const cwd = path.join(context.root, packageDir);
    const reportFile = path.join(reports, 'coverage-final.json');
    const unfinished = (run: CommandResult) =>
      run.status === 0 &&
      !existsSync(reportFile) &&
      !RUN_SUMMARY.test(stripVTControlCharacters(run.output));
    let result = runLogged(context, log, argv, cwd);
    if (unfinished(result)) {
      result = runLogged(context, log, argv, cwd);
      if (unfinished(result)) {
        return files.map((file) => ({ file, lines: [], branches: [], reason: UNFINISHED_REASON }));
      }
    }
    // The CLI flags above lift only the global thresholds; a package's per-glob thresholds
    // (`'src/log-ingest/**': {…}`) still fail the run. That failure judges whole files, not the
    // diff, so only a failed test or a missing report counts.
    const testsFailed =
      result.status !== 0 &&
      !(
        result.status === 1 && THRESHOLD_ONLY_FAILURE.test(stripVTControlCharacters(result.output))
      );
    if (testsFailed || !existsSync(reportFile)) {
      const reason = `vitest exited ${result.status}${existsSync(reportFile) ? '' : ' without a coverage report'}`;
      return files.map((file) => ({ file, lines: [], branches: [], reason }));
    }
    const report = JSON.parse(readFileSync(reportFile, 'utf8')) as Record<string, IstanbulFile>;
    return files.map((file) => {
      const coverage = report[path.join(context.root, file)];
      if (!coverage)
        return { file, lines: [], branches: [], reason: 'no coverage data for the file' };
      const changed = new Set(changedLines(context.root, context.base, context.head, file));
      return { file, ...istanbulGaps(coverage, changed) };
    });
  } finally {
    rmSync(reports, { recursive: true, force: true });
  }
}

function hasGap(gap: CoverageGap): boolean {
  return gap.reason !== undefined || gap.lines.length > 0 || gap.branches.length > 0;
}

export const diffCoverageGate: Gate = {
  id: 9,
  name: 'diff coverage',
  run(context) {
    const packages = sourcesByPackage(context);
    const goFiles = context.changes
      .filter((change) => change.status !== 'D' && isBridgeSource(change.path))
      .map((change) => change.path);
    if (packages.size === 0 && goFiles.length === 0) {
      return {
        id: this.id,
        name: this.name,
        status: 'not_applicable',
        details: { reason: 'no production source file under src/ or apps/bridge changed' },
      };
    }
    const log: CommandLog[] = [];
    const gaps: CoverageGap[] = [];
    for (const [packageDir, files] of packages)
      gaps.push(...vitestGaps(context, log, packageDir, files));
    if (goFiles.length > 0) gaps.push(...goCoverageGaps(context, log, goFiles));
    const uncovered = gaps.filter(hasGap);
    return {
      id: this.id,
      name: this.name,
      status: uncovered.length === 0 ? 'pass' : 'fail',
      ...commandFields(log),
      details: { files: gaps.map((gap) => gap.file), uncovered },
    };
  },
};
