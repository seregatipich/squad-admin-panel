/**
 * Quality ratchet: measures structural code quality of the panel sources and fails a change that
 * makes it worse. Measured scope, exclusions and tools: `collect.ts`; rules: `compare.ts`;
 * how to use it: docs/development/testing.md#quality-ratchet.
 *
 *   pnpm exec tsx scripts/quality/ratchet.ts --report            # print totals per metric
 *   pnpm exec tsx scripts/quality/ratchet.ts --report --write    # also update the baseline
 *   pnpm exec tsx scripts/quality/ratchet.ts --changed origin/dev
 *
 * `--changed <ref>` measures the working tree and the merge base of `<ref>` and `HEAD` (extracted
 * with `git archive` into a temporary directory and installed offline from the pnpm store, so
 * knip can load the workspace configs) and exits 1 listing every regression. Existing debt does
 * not fail it; only what the change adds does. Run it through `bash scripts/heavy-slot.sh`.
 *
 * Exit status: 0 no regression (or report done), 1 regressions found, 2 usage error.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { GENERATED_FILES, isMeasuredFile, KNIP_CONFIG, measureTree, TOOL_ROOT } from './collect.ts';
import type { Measurement, QualityMetrics } from './compare.ts';
import {
  COMPLEXITY_LIMIT,
  findRegressions,
  LONG_FILE_LIMIT,
  toBaselineMetrics,
} from './compare.ts';

/** Repo-relative path of the committed baseline. */
export const BASELINE_PATH = '.config/quality-baseline.json';

/** Shape of `.config/quality-baseline.json`. */
export interface Baseline {
  generatedAt: string;
  /** Commit the working tree was on when the baseline was written. */
  base: string;
  /** Generated sources left out of every metric, with the reason. */
  generatedFiles: Record<string, string>;
  metrics: QualityMetrics;
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

/** Totals per metric, one row each, as `--report` prints them. */
export function formatTotals(metrics: QualityMetrics): string {
  const rows: [string, string][] = [
    ['import cycles', String(metrics.cycles.length)],
    ['unused exports', String(metrics.unusedExports.length)],
    ['unused files', String(metrics.unusedFiles.length)],
    ['unused dependencies', String(metrics.unusedDeps.length)],
    [`functions above complexity ${COMPLEXITY_LIMIT}`, String(metrics.complexity.length)],
    ['duplicated blocks', String(metrics.duplication.blocks.length)],
    ['duplication %', metrics.duplication.percent.toFixed(2)],
    [`files above ${LONG_FILE_LIMIT} lines`, String(metrics.longFiles.length)],
    ['explicit any', String(metrics.anyCount)],
  ];
  const width = Math.max(...rows.map(([name]) => name.length));
  return rows.map(([name, value]) => `${name.padEnd(width)}  ${value}`).join('\n');
}

/** Measured files that differ between `baseSha` and the working tree, untracked ones included. */
function changedFiles(root: string, baseSha: string): Set<string> {
  const tracked = git(root, ['diff', '--name-only', '--no-renames', baseSha]).split('\n');
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']).split('\n');
  return new Set([...tracked, ...untracked].filter((file) => file && isMeasuredFile(file)));
}

/** Writes `baseSha` into `directory` and installs it offline when the repo itself is installed. */
function extractRevision(root: string, baseSha: string, directory: string): void {
  const archive = spawnSync('git', ['archive', '--format=tar', baseSha], {
    cwd: root,
    maxBuffer: 2 * 1024 * 1024 * 1024,
  });
  if (archive.status !== 0) throw new Error(`git archive ${baseSha} failed: ${archive.stderr}`);
  const untar = spawnSync('tar', ['-x', '-C', directory], { input: archive.stdout });
  if (untar.status !== 0) throw new Error(`tar failed: ${untar.stderr}`);
  // Both sides are judged by the working tree's knip config, so a config edit is not a regression.
  mkdirSync(path.join(directory, '.config'), { recursive: true });
  copyFileSync(path.join(root, KNIP_CONFIG), path.join(directory, KNIP_CONFIG));
  if (!existsSync(path.join(root, 'node_modules'))) return;
  const install = (mode: string) =>
    spawnSync('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', mode], {
      cwd: directory,
      stdio: ['ignore', 'ignore', 'pipe'],
      encoding: 'utf8',
    });
  const offline = install('--offline');
  if (offline.status === 0) return;
  const online = install('--prefer-offline');
  if (online.status !== 0) throw new Error(`pnpm install of ${baseSha} failed: ${online.stderr}`);
}

function report(root: string, write: boolean): number {
  const started = Date.now();
  const metrics = toBaselineMetrics(measureTree(root));
  console.log(formatTotals(metrics));
  console.log(`measured in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (!write) return 0;
  const baseline: Baseline = {
    generatedAt: new Date().toISOString(),
    base: git(root, ['rev-parse', 'HEAD']),
    generatedFiles: GENERATED_FILES,
    metrics,
  };
  writeFileSync(path.join(root, BASELINE_PATH), `${JSON.stringify(baseline, null, 2)}\n`);
  // Biome's JSON layout differs from JSON.stringify's; formatting here keeps `biome check .` green.
  execFileSync(
    path.join(TOOL_ROOT, 'node_modules', '.bin', 'biome'),
    ['format', '--write', BASELINE_PATH],
    {
      cwd: root,
      stdio: 'ignore',
    },
  );
  console.log(`wrote ${BASELINE_PATH}`);
  return 0;
}

function changed(root: string, baseRef: string): number {
  const baseSha = git(root, ['merge-base', baseRef, 'HEAD']);
  const files = changedFiles(root, baseSha);
  console.log(`base ${baseSha.slice(0, 12)} (${baseRef}), ${files.size} measured files changed`);
  const directory = mkdtempSync(path.join(tmpdir(), 'quality-base-'));
  let base: Measurement;
  try {
    extractRevision(root, baseSha, directory);
    base = measureTree(directory, { complexityFiles: [...files] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const head = measureTree(root, { complexityFiles: [...files] });
  const regressions = findRegressions(base, head, files);
  if (regressions.length === 0) {
    console.log('quality ratchet: no regression');
    return 0;
  }
  console.log(`quality ratchet: ${regressions.length} regression(s)`);
  for (const regression of regressions)
    console.log(`  [${regression.metric}] ${regression.detail}`);
  return 1;
}

const USAGE = 'usage: ratchet.ts --report [--write] | --changed <baseRef>';

/** CLI entry; returns the exit status. */
export function main(argv: readonly string[], cwd = process.cwd()): number {
  const root = git(cwd, ['rev-parse', '--show-toplevel']);
  if (argv[0] === '--report') return report(root, argv.includes('--write'));
  if (argv[0] === '--changed' && argv[1]) return changed(root, argv[1]);
  console.error(USAGE);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
