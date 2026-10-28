/**
 * Gate 10 (plan.md 3.5): no mutant survives on a changed line.
 *
 * Stryker runs only where it works today: `packages/shared-config`, pinned to Vitest 4 because
 * Stryker's Vitest runner kills no mutants on Vitest 5 (#159,
 * https://github.com/stryker-mutator/stryker-js/issues/6210). Every other package is on Vitest 5,
 * so for them the gate is `not_applicable` and gates 3, 4 and 9 carry the test-strength check.
 * The run is scoped to the changed line ranges (`--mutate src/x.ts:12-20`); a `Survived` or
 * `NoCoverage` mutant in the JSON report fails the gate (a written justification is the
 * reviewer's call, not this script's).
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  type CommandLog,
  changedLines,
  commandFields,
  type Gate,
  type GateContext,
  isTestCode,
  runLogged,
  toRanges,
} from './context.ts';

/** Packages whose Stryker setup kills mutants (#159). */
const STRYKER_PACKAGES = ['packages/shared-config'];
const REPORT = 'reports/mutation/mutation.json';
const STRYKER_TIMEOUT_MS = 30 * 60_000;

interface MutationReport {
  files: Record<
    string,
    {
      mutants: Array<{
        mutatorName: string;
        status: string;
        location: { start: { line: number } };
      }>;
    }
  >;
}

/** `--mutate` entries (`src/file.ts:start-end`) for the changed source lines of one package. */
function mutateRanges(context: GateContext, packageDir: string): string[] {
  return context.changes
    .filter(
      (change) =>
        change.status !== 'D' &&
        change.path.startsWith(`${packageDir}/src/`) &&
        change.path.endsWith('.ts') &&
        !isTestCode(change.path),
    )
    .flatMap((change) => {
      const file = path.posix.relative(packageDir, change.path);
      const lines = changedLines(context.root, context.base, context.head, change.path);
      return toRanges(lines).map(([start, end]) => `${file}:${start}-${end}`);
    });
}

function survivors(report: MutationReport): string[] {
  return Object.entries(report.files).flatMap(([file, entry]) =>
    entry.mutants
      .filter((mutant) => mutant.status === 'Survived' || mutant.status === 'NoCoverage')
      .map(
        (mutant) =>
          `${file}:${mutant.location.start.line} ${mutant.mutatorName} (${mutant.status})`,
      ),
  );
}

function runStryker(
  context: GateContext,
  log: CommandLog[],
  packageDir: string,
  ranges: readonly string[],
): string[] {
  const cwd = path.join(context.root, packageDir);
  const reportFile = path.join(cwd, REPORT);
  rmSync(reportFile, { force: true });
  const argv = [
    path.join(cwd, 'node_modules/.bin/stryker'),
    'run',
    '--mutate',
    ranges.join(','),
    '--reporters',
    'json,clear-text',
  ];
  const result = runLogged(context, log, argv, cwd, STRYKER_TIMEOUT_MS);
  if (!existsSync(reportFile))
    return [`${packageDir}: stryker exited ${result.status} without ${REPORT}`];
  const report = JSON.parse(readFileSync(reportFile, 'utf8')) as MutationReport;
  return survivors(report).map((entry) => `${packageDir}/${entry}`);
}

export const mutationGate: Gate = {
  id: 10,
  name: 'mutation',
  run(context) {
    const targets = STRYKER_PACKAGES.map((packageDir) => ({
      packageDir,
      ranges: mutateRanges(context, packageDir),
    })).filter((target) => target.ranges.length > 0);
    if (targets.length === 0) {
      return {
        id: this.id,
        name: this.name,
        status: 'not_applicable',
        details: {
          reason: `no changed source line in ${STRYKER_PACKAGES.join(', ')}; Stryker kills no mutants on Vitest 5 (#159), so the other packages rely on gates 3, 4 and 9`,
        },
      };
    }
    const log: CommandLog[] = [];
    const surviving = targets.flatMap((target) =>
      runStryker(context, log, target.packageDir, target.ranges),
    );
    return {
      id: this.id,
      name: this.name,
      status: surviving.length === 0 ? 'pass' : 'fail',
      ...commandFields(log),
      details: { mutate: targets, surviving },
    };
  },
};
