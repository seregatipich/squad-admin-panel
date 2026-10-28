/**
 * Gate 6 (plan.md 3.5): the change stays within the task's `diff_budget` — at most `lines`
 * added or modified non-test lines and at most `files` production files with non-deletion
 * changes. Counted from `git diff --numstat`: test code, documentation (`docs/**`, `*.md`),
 * generated sources (`GENERATED_FILES` of the quality ratchet) and Drizzle migrations
 * (`packages/db/drizzle/**`) are excluded, and deleted lines never count, so a pure deletion
 * passes whatever its size.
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

function numstat(context: GateContext): Array<{ file: string; added: number }> {
  const output = git(context.root, [
    'diff',
    '--numstat',
    '--no-renames',
    context.base,
    context.head,
  ]);
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added = '0', , file = ''] = line.split('\t');
      // Binary files show `-`; they change a file but add no countable line.
      return { file, added: added === '-' ? 0 : Number(added) };
    });
}

export const diffBudgetGate: Gate = {
  id: 6,
  name: 'diff budget',
  run(context) {
    const budget = context.task.diff_budget;
    const counted: Array<{ file: string; added: number }> = [];
    const excluded: Record<string, string> = {};
    for (const entry of numstat(context)) {
      const reason = exclusion(entry.file);
      if (reason) excluded[entry.file] = reason;
      else counted.push(entry);
    }
    const lines = counted.reduce((total, entry) => total + entry.added, 0);
    const productionFiles = counted.filter((entry) => entry.added > 0).map((entry) => entry.file);
    const withinBudget = lines <= budget.lines && productionFiles.length <= budget.files;
    return {
      id: this.id,
      name: this.name,
      status: withinBudget ? 'pass' : 'fail',
      details: { budget, lines, productionFiles, excluded },
    };
  },
};
