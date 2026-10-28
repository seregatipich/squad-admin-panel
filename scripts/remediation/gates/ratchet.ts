/**
 * Gate 8 (plan.md 3.5): the quality ratchet finds no regression. Delegates to
 * `scripts/quality/ratchet.ts --changed <base>` of the verifier's own checkout, run in the
 * checkout under test. Not applicable when no measured source file and no `package.json` changed,
 * because nothing else can move a ratchet metric.
 */
import path from 'node:path';
import { isMeasuredFile } from '../../quality/collect.ts';
import { type CommandLog, commandFields, type Gate, runLogged } from './context.ts';

/** Ten minutes: two whole-tree measurements plus an offline install of the base revision. */
const RATCHET_TIMEOUT_MS = 10 * 60_000;

export const ratchetGate: Gate = {
  id: 8,
  name: 'quality ratchet',
  run(context) {
    const relevant = context.changes
      .map((change) => change.path)
      .filter((file) => isMeasuredFile(file) || path.posix.basename(file) === 'package.json');
    if (relevant.length === 0) {
      return {
        id: this.id,
        name: this.name,
        status: 'not_applicable',
        details: { reason: 'no measured source file or package.json changed' },
      };
    }
    const log: CommandLog[] = [];
    const argv = [
      path.join(context.toolRoot, 'node_modules/.bin/tsx'),
      path.join(context.toolRoot, 'scripts/quality/ratchet.ts'),
      '--changed',
      context.base,
    ];
    const result = runLogged(context, log, argv, context.root, RATCHET_TIMEOUT_MS);
    return {
      id: this.id,
      name: this.name,
      status: result.status === 0 ? 'pass' : 'fail',
      ...commandFields(log),
      details: { files: relevant },
    };
  },
};
