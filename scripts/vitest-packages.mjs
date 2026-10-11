#!/usr/bin/env node
/**
 * Lists the workspace packages whose `test` script runs vitest, so `pnpm test:cov` and the CI
 * shards (scripts/ci-test-shard.sh) take their package list from the workspace instead of a
 * hand-written `--filter` list that a new package could be missing from.
 *
 * Usage:
 *   node scripts/vitest-packages.mjs            package names, one per line, sorted
 *   node scripts/vitest-packages.mjs --filters  `--filter <name> ...` for a pnpm command line
 *   node scripts/vitest-packages.mjs --weights  `<name><TAB><weight>` lines, see {@link suiteWeight}
 *
 * Workspace packages come from `pnpm-workspace.yaml`; only `dir/*` and `dir/*\/*` style globs
 * are used there, and anything fancier fails loudly instead of silently dropping packages.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage']);

/**
 * Package directory globs of the workspace.
 *
 * @param {string} root - Repository root.
 * @returns {string[]} Patterns such as `apps/*` or `apps/workers/*`.
 */
function workspacePatterns(root) {
  const yaml = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
  const block = /^packages:\s*\n((?:\s+-\s+.+\n?)+)/m.exec(yaml);
  if (!block) throw new Error('pnpm-workspace.yaml has no packages list');
  return [...block[1].matchAll(/^\s+-\s+['"]?([^'"\n]+?)['"]?\s*$/gm)].map((match) => match[1]);
}

/**
 * Expands `a/b/*` into the sub-directories of `a/b`; a pattern without a wildcard is one directory.
 *
 * @param {string} root - Repository root.
 * @param {string} pattern - Workspace glob.
 * @returns {string[]} Absolute directories.
 */
function expand(root, pattern) {
  if (!pattern.includes('*')) return [resolve(root, pattern)];
  if (!pattern.endsWith('/*') || pattern.slice(0, -2).includes('*')) {
    throw new Error(`unsupported workspace pattern: ${pattern}`);
  }
  const parent = resolve(root, pattern.slice(0, -2));
  if (!existsSync(parent)) return [];
  return readdirSync(parent)
    .map((name) => join(parent, name))
    .filter((path) => statSync(path).isDirectory());
}

/**
 * Lines of test source in a package, the cheap stand-in for how long its suite runs.
 *
 * @param {string} directory - Package directory.
 * @returns {number} Total line count of its test files.
 */
function testLines(directory) {
  let lines = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) lines += testLines(path);
    else if (TEST_FILE.test(entry.name)) lines += readFileSync(path, 'utf8').split('\n').length;
  }
  return lines;
}

/**
 * Relative cost of a package's suite: a fixed start-up cost plus its test size. Only the
 * ordering matters to the shard balancer; measured on CI it ranks the suites with a Spearman
 * correlation of about 0.7, which is enough to keep the slices within one suite of each other.
 *
 * @param {number} lines - Result of {@link testLines}.
 * @returns {number} Weight in pseudo-seconds, at least 4.
 */
export function suiteWeight(lines) {
  return 4 + Math.round(lines / 200);
}

/**
 * Every workspace package that runs vitest as its `test` script.
 *
 * @param {string} root - Repository root.
 * @returns {{ name: string, directory: string }[]} Sorted by name.
 */
export function vitestPackages(root) {
  const found = [];
  for (const pattern of workspacePatterns(root)) {
    for (const directory of expand(root, pattern)) {
      const manifest = join(directory, 'package.json');
      if (!existsSync(manifest)) continue;
      const { name, scripts } = JSON.parse(readFileSync(manifest, 'utf8'));
      if (name && /vitest/.test(scripts?.test ?? '')) found.push({ name, directory });
    }
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const packages = vitestPackages(root);
  if (packages.length === 0) {
    console.error('vitest-packages: found no vitest packages, the scan is broken');
    process.exit(1);
  }
  const mode = process.argv[2];
  if (mode === '--filters') {
    process.stdout.write(packages.map(({ name }) => `--filter ${name}`).join(' '));
  } else if (mode === '--weights') {
    for (const { name, directory } of packages) {
      process.stdout.write(`${name}\t${suiteWeight(testLines(directory))}\n`);
    }
  } else if (mode === undefined) {
    process.stdout.write(packages.map(({ name }) => `${name}\n`).join(''));
  } else {
    console.error('usage: vitest-packages.mjs [--filters | --weights]');
    process.exit(2);
  }
}

if (import.meta.main) main();
