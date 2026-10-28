/**
 * Gate 2 (plan.md 3.5): protected paths stay unchanged unless the task lists them in
 * `protected_exceptions`.
 *
 * The protected list is the one the executor's edit hook enforces (`scripts/protect-tests-hook.ts`),
 * consulted through its `decide()` so the two never drift: a path that existed at base and is a
 * test file or under `test/`, plus the always-protected verification and configuration paths. On
 * top of that, a changed coverage threshold in a Vitest or Stryker config counts as protected.
 */
import { decide } from '../../protect-tests-hook.ts';
import { fileAt, type Gate, type GateContext, git, matchesAnyGlob } from './context.ts';

const THRESHOLD_CONFIG = /(^|\/)(vitest[^/]*\.config|stryker\.config)\.[^/]+$/;
const THRESHOLD_LINE = /threshold|\b(lines|branches|functions|statements|break)\s*:/i;

function isProtected(context: GateContext, file: string): boolean {
  const existedAtBase = fileAt(context.root, context.base, file) !== undefined;
  return !decide({
    toolName: 'Edit',
    filePath: file,
    exists: existedAtBase,
    exceptions: context.task.protected_exceptions,
    active: true,
  }).allow;
}

function changesThreshold(context: GateContext, file: string): boolean {
  if (!THRESHOLD_CONFIG.test(file)) return false;
  if (matchesAnyGlob(file, context.task.protected_exceptions)) return false;
  const diff = git(context.root, ['diff', '-U0', context.base, context.head, '--', file]);
  return diff
    .split('\n')
    .some((line) => /^[+-](?![+-])/.test(line) && THRESHOLD_LINE.test(line.slice(1)));
}

export const protectedPathsGate: Gate = {
  id: 2,
  name: 'protected paths',
  run(context) {
    const files = context.changes.map((change) => change.path);
    const touched = files.filter((file) => isProtected(context, file));
    const thresholds = files.filter((file) => changesThreshold(context, file));
    return {
      id: this.id,
      name: this.name,
      status: touched.length + thresholds.length === 0 ? 'pass' : 'fail',
      details: {
        protectedExceptions: context.task.protected_exceptions,
        touched,
        coverageThresholdChanges: thresholds,
      },
    };
  },
};
