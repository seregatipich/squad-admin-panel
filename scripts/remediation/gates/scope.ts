/** Gate 1 (plan.md 3.5): every changed path is inside the task's `allowed_paths`. */
import { type Gate, matchesAnyGlob } from './context.ts';

export const scopeGate: Gate = {
  id: 1,
  name: 'scope',
  run(context) {
    const outside = context.changes
      .map((change) => change.path)
      .filter((file) => !matchesAnyGlob(file, context.task.allowed_paths));
    return {
      id: this.id,
      name: this.name,
      status: outside.length === 0 ? 'pass' : 'fail',
      details: { allowedPaths: context.task.allowed_paths, outside },
    };
  },
};
