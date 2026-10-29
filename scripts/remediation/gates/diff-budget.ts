/**
 * Gate 6 (plan.md 3.5): the change stays within the task's `diff_budget` — at most `lines`
 * added or modified non-test lines and at most `files` production files with non-deletion
 * changes. Counted from `git diff --numstat`: test code, documentation (`docs/**`, `*.md`),
 * generated sources (`GENERATED_FILES` of the quality ratchet) and Drizzle migrations
 * (`packages/db/drizzle/**`) are excluded, and deleted lines never count, so a pure deletion
 * passes whatever its size. A line moved between counted files (an added line whose trimmed text
 * matches a deleted one of at least {@link MIN_MOVED_LENGTH} characters) is counted once, as the
 * deletion: extracting a function into a new module adds no new logic.
 */
import { GENERATED_FILES } from '../../quality/collect.ts';
import { type Gate, type GateContext, git, isTestCode, matchesAnyGlob } from './context.ts';

const EXCLUDED_GLOBS = ['docs/**', '**/*.md', 'packages/db/drizzle/**'];

/** Why a path does not count against the budget, or `undefined` when it does. */
function exclusion(file: string): string | undefined {
  if (isTestCode(file)) return 'test code';
  if (file in GENERATED_FILES) return 'generated';
  if (matchesAnyGlob(file, EXCLUDED_GLOBS)) return 'documentation or migration';
  return undefined;
}

/** Shorter trimmed lines (`}`, `fi`, `return;`) match by chance and always count as added. */
const MIN_MOVED_LENGTH = 8;

/** Added and deleted lines per file, from `git diff -U0`. */
function diffLines(context: GateContext): Map<string, { added: string[]; deleted: string[] }> {
  const output = git(context.root, [
    'diff',
    '-U0',
    '--no-renames',
    '--no-color',
    context.base,
    context.head,
  ]);
  const files = new Map<string, { added: string[]; deleted: string[] }>();
  let oldFile = '';
  let current: { added: string[]; deleted: string[] } | undefined;
  for (const line of output.split('\n')) {
    if (line.startsWith('--- ')) {
      oldFile = line.slice(6);
    } else if (line.startsWith('+++ ')) {
      const file = line === '+++ /dev/null' ? oldFile : line.slice(6);
      current = files.get(file) ?? { added: [], deleted: [] };
      files.set(file, current);
    } else if (line.startsWith('+')) {
      current?.added.push(line.slice(1));
    } else if (line.startsWith('-')) {
      current?.deleted.push(line.slice(1));
    }
  }
  return files;
}

export const diffBudgetGate: Gate = {
  id: 6,
  name: 'diff budget',
  run(context) {
    const budget = context.task.diff_budget;
    const files = diffLines(context);
    const excluded: Record<string, string> = {};
    const deletedPool = new Map<string, number>();
    for (const [file, change] of files) {
      const reason = exclusion(file);
      if (reason) {
        excluded[file] = reason;
        files.delete(file);
        continue;
      }
      for (const text of change.deleted.map((line) => line.trim())) {
        if (text.length >= MIN_MOVED_LENGTH)
          deletedPool.set(text, (deletedPool.get(text) ?? 0) + 1);
      }
    }
    let moved = 0;
    const counted: Array<{ file: string; added: number }> = [];
    for (const [file, change] of files) {
      let added = 0;
      for (const text of change.added.map((line) => line.trim())) {
        const available = deletedPool.get(text) ?? 0;
        if (available > 0) {
          deletedPool.set(text, available - 1);
          moved += 1;
        } else {
          added += 1;
        }
      }
      counted.push({ file, added });
    }
    const lines = counted.reduce((total, entry) => total + entry.added, 0);
    const productionFiles = counted.filter((entry) => entry.added > 0).map((entry) => entry.file);
    const withinBudget = lines <= budget.lines && productionFiles.length <= budget.files;
    return {
      id: this.id,
      name: this.name,
      status: withinBudget ? 'pass' : 'fail',
      details: { budget, lines, moved, productionFiles, excluded },
    };
  },
};
