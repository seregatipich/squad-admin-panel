/**
 * Logic of the state CLI's `trace` command (plan.md section 3.2): every finding id of
 * `findings.md` must appear in the `sources` of some task. Re-exported from `state.ts`.
 */
import type { StateFile } from './task-core.ts';

const FINDING_ID = /^(A-[A-Z]+-\d+[a-z]?|K-[A-Z]+(?:-\d+)?|#\d+)$/;

/**
 * Extracts finding ids from the findings catalogue: the first cell of each Markdown table row,
 * split on commas, keeping `A-*`, `K-*` and `#NNN` ids (`| #171, #181 |` yields both issues).
 */
export function parseFindingIds(markdown: string): string[] {
  const ids = new Set<string>();
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|')) continue;
    const firstCell = line.split('|')[1] ?? '';
    for (const candidate of firstCell.split(',')) {
      const id = candidate.trim();
      if (FINDING_ID.test(id)) ids.add(id);
    }
  }
  return [...ids];
}

/** Returns the finding ids that no task lists in its `sources`. */
export function traceFindings(file: StateFile, findingIds: string[]): string[] {
  const covered = new Set(file.tasks.flatMap((task) => task.sources));
  return findingIds.filter((id) => !covered.has(id));
}
