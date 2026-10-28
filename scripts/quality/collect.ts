/**
 * Collectors of the quality ratchet. Each one measures a tree on disk (the repository, an
 * extracted base revision, or a test fixture) and returns the shapes `compare.ts` compares.
 *
 * Tools: Biome (`complexity/noExcessiveCognitiveComplexity`), knip (unused exports, files and
 * dependencies and runtime import cycles; config `.config/knip.json` of the measured tree) and
 * jscpd (duplicated blocks; config `.config/jscpd.json` of this repository). The binaries
 * always come from this repository's `node_modules`, so a fixture or an extracted base tree needs
 * none of its own.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComplexityEntry, DuplicationBlock, Measurement } from './compare.ts';
import { LONG_FILE_LIMIT } from './compare.ts';

/** Root of the repository that holds this script and its tool binaries. */
export const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** knip config of a measured tree, relative to its root. */
export const KNIP_CONFIG = '.config/knip.json';

/** Directories measured, relative to the tree root; `packages/*` is expanded per package. */
export const SCOPE_DIRS = ['apps/api/src', 'apps/workers/src', 'apps/web/src', 'packages/*/src'];

/** Generated sources left out of every metric, with the reason recorded in the baseline. */
export const GENERATED_FILES: Record<string, string> = {
  'apps/web/src/lib/asset-manifest.ts':
    'icon lists written by scripts/client-assets/gen-manifest.py from the asset plan',
  'packages/shared-config/src/vehicle-blueprints.ts':
    'table written by scripts/client-assets/vehicle_blueprints.py from the game data export',
};

const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const TEST_FILE = /(\.test\.|\.spec\.|(^|\/)test\/|(^|\/)tests\/|(^|\/)__tests__\/)/;
/** `: any`, `as any`, `<any>`, `, any>`, `| any`, `=> any`; comments are stripped first. */
const ANY_PATTERN = /(?:[:<,|&]\s*|=>\s*|\bas\s+)any(?![\w$])/g;

/** True when a repo-relative path is a measured source file. */
export function isMeasuredFile(file: string): boolean {
  if (!SOURCE_FILE.test(file) || TEST_FILE.test(file) || file.endsWith('.d.ts')) return false;
  if (file.startsWith('packages/db/drizzle/') || file in GENERATED_FILES) return false;
  return SCOPE_DIRS.some((dir) => {
    const [group, name, ...rest] = dir.split('/');
    const parts = file.split('/');
    if (parts[0] !== group || parts.slice(2, 2 + rest.length).join('/') !== rest.join('/')) {
      return false;
    }
    return name === '*' || parts[1] === name;
  });
}

/** Every measured file under `root`, repo-relative with `/` separators, sorted. */
export function listMeasuredFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (relative: string) => {
    const absolute = path.join(root, relative);
    if (!existsSync(absolute)) return;
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const child = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (isMeasuredFile(child)) files.push(child);
    }
  };
  for (const group of ['apps', 'packages']) {
    const groupDir = path.join(root, group);
    if (!existsSync(groupDir)) continue;
    for (const name of readdirSync(groupDir)) {
      if (statSync(path.join(groupDir, name)).isDirectory()) walk(`${group}/${name}/src`);
    }
  }
  return files.sort();
}

function toolBinary(name: string): string {
  return path.join(TOOL_ROOT, 'node_modules', '.bin', name);
}

/** Runs a tool and returns its stdout; a crash (no output and a failing status) throws. */
function runTool(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.stdout.trim() === '') {
    throw new Error(`${path.basename(command)} exited ${result.status}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

const COMPLEXITY_NOTICE =
  /title=lint\/complexity\/noExcessiveCognitiveComplexity,file=([^,]+),line=(\d+),.*complexity of (\d+)/;

/**
 * Parses Biome's GitHub reporter output into complexity entries. Each function is keyed by its
 * file and the trimmed text of the line Biome points at, so an edit above a function does not
 * make it look new; repeats of the same text in one file get `#2`, `#3`, ... in line order.
 */
export function parseComplexity(
  output: string,
  root: string,
  readLines: (file: string) => string[] = (file) =>
    readFileSync(path.join(root, file), 'utf8').split('\n'),
): ComplexityEntry[] {
  const hits: { file: string; line: number; score: number }[] = [];
  for (const raw of output.split('\n')) {
    const match = COMPLEXITY_NOTICE.exec(raw);
    if (!match) continue;
    const [, rawFile = '', line = '0', score = '0'] = match;
    const file = path.isAbsolute(rawFile)
      ? path.relative(root, rawFile).split(path.sep).join('/')
      : rawFile;
    if (isMeasuredFile(file)) hits.push({ file, line: Number(line), score: Number(score) });
  }
  hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const seen = new Map<string, number>();
  const linesByFile = new Map<string, string[]>();
  return hits.map(({ file, line, score }) => {
    if (!linesByFile.has(file)) linesByFile.set(file, readLines(file));
    const text = (linesByFile.get(file)?.[line - 1] ?? '').trim();
    const base = `${file}::${text}`;
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return { key: occurrence === 1 ? base : `${base}#${occurrence}`, file, score };
  });
}

/** Functions above the Biome threshold in `files` (repo-relative) under `root`. */
export function collectComplexity(root: string, files: readonly string[]): ComplexityEntry[] {
  if (files.length === 0) return [];
  const output = runTool(
    toolBinary('biome'),
    [
      'lint',
      '--only=complexity/noExcessiveCognitiveComplexity',
      '--reporter=github',
      '--max-diagnostics=none',
      '--vcs-enabled=false',
      '--colors=off',
      ...files,
    ],
    root,
  );
  return parseComplexity(output, root);
}

interface KnipIssueItem {
  name: string;
}

interface KnipIssue {
  file: string;
  /** Non-empty when the file itself is unused. */
  files?: unknown[];
  dependencies?: KnipIssueItem[];
  devDependencies?: KnipIssueItem[];
  optionalPeerDependencies?: KnipIssueItem[];
  exports?: KnipIssueItem[];
  types?: KnipIssueItem[];
  /** Each cycle through this file as the list of its members. */
  cycles?: KnipIssueItem[][];
}

/** knip 6's JSON reporter output: one row per file, one array per issue type. */
interface KnipReport {
  issues?: KnipIssue[];
}

/** True for the `package.json` of a workspace whose `src` is in the scope. */
function isMeasuredWorkspaceManifest(file: string): boolean {
  return /^(apps\/(api|workers|web)|packages\/[^/]+)\/package\.json$/.test(file);
}

/** What knip contributes to a measurement. */
export interface KnipFindings {
  cycles: string[][];
  unusedExports: string[];
  unusedFiles: string[];
  unusedDeps: string[];
}

/**
 * Import cycles and unused exports, files and dependencies from knip's JSON report, limited to
 * the scope. knip lists a cycle once per member file; each is kept once, as its sorted members.
 */
export function parseKnip(report: KnipReport): KnipFindings {
  const cycles = new Map<string, string[]>();
  const unusedExports: string[] = [];
  const unusedDeps: string[] = [];
  const unusedFiles: string[] = [];
  for (const issue of report.issues ?? []) {
    if (isMeasuredWorkspaceManifest(issue.file)) {
      const dependencies = [
        ...(issue.dependencies ?? []),
        ...(issue.devDependencies ?? []),
        ...(issue.optionalPeerDependencies ?? []),
      ];
      for (const dependency of dependencies) unusedDeps.push(`${issue.file}:${dependency.name}`);
    }
    if (!isMeasuredFile(issue.file)) continue;
    for (const cycle of issue.cycles ?? []) {
      const members = [...new Set(cycle.map((member) => member.name))].sort();
      cycles.set(members.join('\n'), members);
    }
    if ((issue.files ?? []).length > 0) unusedFiles.push(issue.file);
    for (const item of [...(issue.exports ?? []), ...(issue.types ?? [])]) {
      unusedExports.push(`${issue.file}:${item.name}`);
    }
  }
  return {
    cycles: [...cycles.values()].sort((a, b) => a.join('\n').localeCompare(b.join('\n'))),
    unusedExports: unusedExports.sort(),
    unusedFiles: unusedFiles.sort(),
    unusedDeps: unusedDeps.sort(),
  };
}

/** Issue types requested from knip; `cycles` is not in knip's default set. */
const KNIP_ISSUE_TYPES = 'files,dependencies,exports,types,cycles';

/**
 * Runs knip over the tree at `root` with its `.config/knip.json`.
 *
 * Import cycles come from knip too. Like Biome's `noImportCycles` with its default `ignoreTypes`,
 * knip skips `import type`, so only cycles that exist at runtime count. Biome's rule itself is not
 * used: it reports single imports, not cycles, and its project scanner held about 9 GB for more
 * than 25 minutes over this scope without finishing (2026-10-28); knip needs a few seconds.
 */
export function collectKnip(root: string): KnipFindings {
  const output = runTool(
    toolBinary('knip'),
    [
      '--config',
      KNIP_CONFIG,
      '--include',
      KNIP_ISSUE_TYPES,
      '--reporter',
      'json',
      '--no-progress',
      '--no-exit-code',
      '--no-config-hints',
    ],
    root,
  );
  return parseKnip(JSON.parse(output) as KnipReport);
}

interface JscpdLocation {
  name: string;
}

interface JscpdReport {
  statistics?: { total?: { percentage?: number } };
  duplicates?: {
    lines: number;
    fragment?: string;
    firstFile: JscpdLocation;
    secondFile: JscpdLocation;
  }[];
}

/**
 * Duplicated blocks from jscpd's JSON report. A block is keyed by its two files and a hash of
 * the duplicated text with whitespace collapsed, so moving it inside a file keeps the key.
 */
export function parseDuplication(report: JscpdReport, root: string) {
  const relative = (name: string) =>
    path.isAbsolute(name) ? path.relative(root, name).split(path.sep).join('/') : name;
  const blocks: DuplicationBlock[] = [];
  for (const duplicate of report.duplicates ?? []) {
    const files = [relative(duplicate.firstFile.name), relative(duplicate.secondFile.name)].sort();
    const text = (duplicate.fragment ?? '').replace(/\s+/g, ' ').trim();
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 16);
    blocks.push({
      key: `${files.join(' | ')} | ${hash}`,
      files: files as [string, string],
      lines: duplicate.lines,
    });
  }
  blocks.sort((a, b) => a.key.localeCompare(b.key));
  const percent = Math.round((report.statistics?.total?.percentage ?? 0) * 100) / 100;
  return { percent, blocks };
}

/** Runs jscpd over `files` under `root` with this repository's `.config/jscpd.json`. */
export function collectDuplication(root: string, files: readonly string[]) {
  if (files.length === 0) return { percent: 0, blocks: [] };
  const outputDir = mkdtempSync(path.join(tmpdir(), 'quality-jscpd-'));
  try {
    runTool(
      toolBinary('jscpd'),
      [
        '--config',
        path.join(TOOL_ROOT, '.config', 'jscpd.json'),
        '--reporters',
        'json',
        '--output',
        outputDir,
        '--absolute',
        '--silent',
        ...files,
      ],
      root,
    );
    const reportPath = path.join(outputDir, 'jscpd-report.json');
    if (!existsSync(reportPath)) return { percent: 0, blocks: [] };
    return parseDuplication(JSON.parse(readFileSync(reportPath, 'utf8')) as JscpdReport, root);
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

/** Number of explicit `any` annotations, assertions and type arguments in a source text. */
export function countAny(text: string): number {
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  return withoutComments.match(ANY_PATTERN)?.length ?? 0;
}

/** Line count as editors show it: a trailing newline does not start another line. */
export function countLines(text: string): number {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/**
 * Measures the tree at `root`. Every metric covers the whole scope except complexity, which runs
 * Biome only on `complexityFiles` when given (the changed files in `--changed` mode).
 */
export function measureTree(
  root: string,
  options: { complexityFiles?: readonly string[] } = {},
): Measurement {
  const files = listMeasuredFiles(root);
  const lineCounts: Record<string, number> = {};
  const anyCounts: Record<string, number> = {};
  for (const file of files) {
    const text = readFileSync(path.join(root, file), 'utf8');
    lineCounts[file] = countLines(text);
    anyCounts[file] = countAny(text);
  }
  const scope = new Set(files);
  const complexityFiles = (options.complexityFiles ?? files).filter((file) => scope.has(file));
  return {
    ...collectKnip(root),
    complexity: collectComplexity(root, complexityFiles),
    duplication: collectDuplication(root, files),
    longFiles: files
      .filter((file) => (lineCounts[file] ?? 0) > LONG_FILE_LIMIT)
      .map((file) => ({ file, lines: lineCounts[file] ?? 0 })),
    anyCount: Object.values(anyCounts).reduce((total, count) => total + count, 0),
    lineCounts,
    anyCounts,
  };
}
