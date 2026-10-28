/**
 * Pure comparisons of the quality ratchet: given the metrics of a base tree and of the working
 * tree, each function returns the regressions of one metric. Nothing here touches the file
 * system or spawns a tool, so `scripts/quality-ratchet.test.ts` drives every rule with literal
 * fixtures. The collectors that produce these shapes live in `collect.ts`.
 */

/** Biome's default `noExcessiveCognitiveComplexity` threshold; a function above it is debt. */
export const COMPLEXITY_LIMIT = 15;

/** A source file longer than this many lines is debt. */
export const LONG_FILE_LIMIT = 400;

/** One function Biome reported above {@link COMPLEXITY_LIMIT}. */
export interface ComplexityEntry {
  /** `<file>::<trimmed source line of the function>` plus `#<n>` for the n-th repeat in a file. */
  key: string;
  file: string;
  score: number;
}

/** One duplicated block found by jscpd. */
export interface DuplicationBlock {
  /** Both file names, sorted, plus a hash of the duplicated text; stable under line shifts. */
  key: string;
  files: [string, string];
  lines: number;
}

/** The metrics stored in `.config/quality-baseline.json`. */
export interface QualityMetrics {
  /** Runtime import cycles (knip; `import type` does not count), each a sorted file list. */
  cycles: string[][];
  /** `<file>:<export name>` for every export knip finds unused. */
  unusedExports: string[];
  unusedFiles: string[];
  /** `<package.json path>:<dependency name>` for every unused dependency. */
  unusedDeps: string[];
  complexity: ComplexityEntry[];
  duplication: { percent: number; blocks: DuplicationBlock[] };
  longFiles: { file: string; lines: number }[];
  anyCount: number;
}

/**
 * Everything one measurement produces: the stored metrics plus the per-file line and `any`
 * counts the changed-file rules need but the baseline does not keep.
 */
export interface Measurement extends QualityMetrics {
  lineCounts: Record<string, number>;
  anyCounts: Record<string, number>;
}

/** One rule broken by the working tree, ready to print. */
export interface Regression {
  metric:
    | 'cycle'
    | 'unused-export'
    | 'unused-file'
    | 'unused-dep'
    | 'complexity'
    | 'duplication'
    | 'long-file'
    | 'any';
  detail: string;
}

/** Identity of a cycle: its members in sorted order. A cycle that gains a member is new. */
function cycleKey(cycle: string[]): string {
  return [...cycle].sort().join(' <-> ');
}

/** Cycles of `head` that do not exist in `base`. */
export function newCycles(base: string[][], head: string[][]): string[][] {
  const known = new Set(base.map(cycleKey));
  return head.filter((cycle) => !known.has(cycleKey(cycle)));
}

/** Entries of `head` missing from `base` (unused exports, files or dependencies). */
export function newEntries(base: string[], head: string[]): string[] {
  const known = new Set(base);
  return head.filter((entry) => !known.has(entry));
}

/**
 * Functions above the limit in changed files that are new, or whose score rose.
 *
 * @returns one message per function, naming the key and the base and head scores.
 */
export function complexityRegressions(
  base: ComplexityEntry[],
  head: ComplexityEntry[],
  changedFiles: ReadonlySet<string>,
): string[] {
  const baseScores = new Map(base.map((entry) => [entry.key, entry.score]));
  const baseByName = uniqueByName(base);
  const headByName = uniqueByName(head);
  const messages: string[] = [];
  for (const entry of head) {
    if (!changedFiles.has(entry.file) || entry.score <= COMPLEXITY_LIMIT) continue;
    const name = functionName(entry.key);
    const id = `${entry.file}::${name}`;
    // The name fallback only applies when the name is unique on both sides of the diff.
    const before =
      baseScores.get(entry.key) ??
      (name === undefined || !headByName.has(id) ? undefined : baseByName.get(id));
    if (before === undefined) {
      messages.push(`new function above ${COMPLEXITY_LIMIT}: ${entry.key} (${entry.score})`);
    } else if (entry.score > before) {
      messages.push(`complexity rose: ${entry.key} (${before} -> ${entry.score})`);
    }
  }
  return messages;
}

/**
 * The identifier a complexity key's source line declares (`function f(`, `const f =`, `f(` of a
 * method), or `undefined` for an anonymous function. Lets an edit to a function's signature line
 * keep its base score instead of reading as a new function.
 */
export function functionName(key: string): string | undefined {
  const text = key.slice(key.indexOf('::') + 2).replace(/#\d+$/, '');
  const name =
    /^(?:export\s+)?(?:default\s+)?(?:(?:public|private|protected|static|readonly|override)\s+)*(?:async\s+)?(?:function\s*\*?\s*|(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(?:=|\(|<)/.exec(
      text,
    )?.[1];
  // `async (req) => {` matches with `async` as the name: an arrow function has none.
  return name === undefined || KEYWORDS.has(name) ? undefined : name;
}

const KEYWORDS: ReadonlySet<string> = new Set([
  'async',
  'function',
  'return',
  'if',
  'for',
  'while',
  'switch',
  'catch',
]);

/** Base scores by `<file>::<name>` for names that occur once in their file (repeats stay ambiguous). */
function uniqueByName(base: ComplexityEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  const scores = new Map<string, number>();
  for (const entry of base) {
    const name = functionName(entry.key);
    if (name === undefined) continue;
    const id = `${entry.file}::${name}`;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    scores.set(id, entry.score);
  }
  for (const [id, count] of counts) if (count > 1) scores.delete(id);
  return scores;
}

/** Duplicated blocks that involve a changed file and did not exist at base. */
export function duplicationRegressions(
  base: DuplicationBlock[],
  head: DuplicationBlock[],
  changedFiles: ReadonlySet<string>,
): DuplicationBlock[] {
  const known = new Set(base.map((block) => block.key));
  return head.filter(
    (block) => block.files.some((file) => changedFiles.has(file)) && !known.has(block.key),
  );
}

/**
 * Changed files that crossed {@link LONG_FILE_LIMIT}, or grew while already above it. A file
 * missing at base counts as zero lines.
 */
export function longFileRegressions(
  baseLines: Record<string, number>,
  headLines: Record<string, number>,
  changedFiles: ReadonlySet<string>,
): string[] {
  const messages: string[] = [];
  for (const file of [...changedFiles].sort()) {
    const after = headLines[file];
    if (after === undefined || after <= LONG_FILE_LIMIT) continue;
    const before = baseLines[file] ?? 0;
    if (before <= LONG_FILE_LIMIT) {
      messages.push(`${file} grew past ${LONG_FILE_LIMIT} lines (${before} -> ${after})`);
    } else if (after > before) {
      messages.push(`${file} is above ${LONG_FILE_LIMIT} lines and grew (${before} -> ${after})`);
    }
  }
  return messages;
}

/** Sum of `counts` over `files`. */
function sumOver(counts: Record<string, number>, files: ReadonlySet<string>): number {
  let total = 0;
  for (const file of files) total += counts[file] ?? 0;
  return total;
}

/**
 * Compares the `any` count of the changed files.
 *
 * @returns a message when the working tree has more `any` in the changed files than base.
 */
export function anyRegression(
  baseCounts: Record<string, number>,
  headCounts: Record<string, number>,
  changedFiles: ReadonlySet<string>,
): string | undefined {
  const before = sumOver(baseCounts, changedFiles);
  const after = sumOver(headCounts, changedFiles);
  if (after <= before) return undefined;
  const files = [...changedFiles]
    .filter((file) => (headCounts[file] ?? 0) > (baseCounts[file] ?? 0))
    .sort();
  return `\`any\` in changed files rose (${before} -> ${after}): ${files.join(', ')}`;
}

/**
 * Every regression of `head` against `base`. Cycles and unused exports, files and dependencies
 * are compared over the whole scope, because an edit in one file can make an export of an
 * untouched file unused; the per-function and per-file rules look only at `changedFiles`.
 */
export function findRegressions(
  base: Measurement,
  head: Measurement,
  changedFiles: ReadonlySet<string>,
): Regression[] {
  const regressions: Regression[] = [];
  const add = (metric: Regression['metric'], details: string[]) => {
    for (const detail of details) regressions.push({ metric, detail });
  };
  add('cycle', newCycles(base.cycles, head.cycles).map(cycleKey));
  add('unused-export', newEntries(base.unusedExports, head.unusedExports));
  add('unused-file', newEntries(base.unusedFiles, head.unusedFiles));
  add('unused-dep', newEntries(base.unusedDeps, head.unusedDeps));
  add('complexity', complexityRegressions(base.complexity, head.complexity, changedFiles));
  add(
    'duplication',
    duplicationRegressions(base.duplication.blocks, head.duplication.blocks, changedFiles).map(
      (block) => `${block.files.join(' and ')} share a new ${block.lines}-line block`,
    ),
  );
  add('long-file', longFileRegressions(base.lineCounts, head.lineCounts, changedFiles));
  const anyMessage = anyRegression(base.anyCounts, head.anyCounts, changedFiles);
  if (anyMessage) add('any', [anyMessage]);
  return regressions;
}

/** Drops the per-file maps so the result is what the baseline file stores. */
export function toBaselineMetrics(measurement: Measurement): QualityMetrics {
  const { lineCounts: _lineCounts, anyCounts: _anyCounts, ...metrics } = measurement;
  return metrics;
}
