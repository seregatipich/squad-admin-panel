/** Gate 5 (plan.md 3.5): every test file the change adds passes three consecutive runs on head. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type CommandLog, commandFields, type Gate } from './context.ts';
import { newTestFiles, runTestFile, testCommand } from './test-commands.ts';

/** Consecutive passes each new test file needs. */
const FLAKE_RUNS = 3;

export const flakeGate: Gate = {
  id: 5,
  name: 'no flakiness',
  run(context) {
    const files = newTestFiles(context);
    if (files.length === 0) {
      return {
        id: this.id,
        name: this.name,
        status: 'not_applicable',
        details: { reason: 'the change adds no test file' },
      };
    }
    const log: CommandLog[] = [];
    const failures: Array<{ file: string; run?: number; reason: string }> = [];
    for (const file of files) {
      const source = readFileSync(path.join(context.root, file), 'utf8');
      const command = testCommand(context, context.root, file, source);
      if (!command) {
        failures.push({ file, reason: 'no test runner for this path' });
        continue;
      }
      for (let run = 1; run <= FLAKE_RUNS; run += 1) {
        if (runTestFile(context, log, context.root, command).status === 0) continue;
        failures.push({ file, run, reason: `failed on run ${run} of ${FLAKE_RUNS}` });
        break;
      }
    }
    return {
      id: this.id,
      name: this.name,
      status: failures.length === 0 ? 'pass' : 'fail',
      ...commandFields(log),
      details: { runs: FLAKE_RUNS, files, failures },
    };
  },
};
