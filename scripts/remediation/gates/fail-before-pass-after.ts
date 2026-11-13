/**
 * Gate 4 (plan.md 3.5): every test file the change adds fails on the base commit and passes on
 * the head commit, so it proves the change instead of describing code that already worked.
 *
 * The base run happens in a temporary detached worktree of the base commit with only the new
 * test files copied in (see `createBaseTree`); both outputs are kept in `details.tests`. A Vitest
 * run that exits 0 without its summary (see `vitestRunUnfinished`) proves neither side, so it fails
 * the file.
 *
 * A task noted `characterization: <reason>` adds tests that pin what the code does today before a
 * refactor replaces it (plan.md section 3.5, "refactors land characterization tests in an earlier
 * commit"); those pass on the base by construction, so they only have to pass on the head. Their
 * strength is shown by the orchestrator's mutation check, not by this gate.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  type CommandLog,
  commandFields,
  type Gate,
  type GateContext,
  trimOutput,
} from './context.ts';
import {
  createBaseTree,
  newTestFiles,
  runTestFile,
  testCommand,
  vitestRunUnfinished,
} from './test-commands.ts';

interface TestVerdict {
  file: string;
  ok: boolean;
  reason?: string;
  base?: { status: number; output: string };
  head?: { status: number; output: string };
}

function judge(
  context: GateContext,
  log: CommandLog[],
  baseDir: string,
  file: string,
): TestVerdict {
  const source = readFileSync(path.join(context.root, file), 'utf8');
  const headCommand = testCommand(context, context.root, file, source);
  const baseCommand = testCommand(context, baseDir, file, source);
  if (!headCommand || !baseCommand)
    return { file, ok: false, reason: 'no test runner for this path' };
  const base = runTestFile(context, log, baseDir, baseCommand);
  const head = runTestFile(context, log, context.root, headCommand);
  const unfinished =
    vitestRunUnfinished(baseCommand.argv, base) || vitestRunUnfinished(headCommand.argv, head);
  const characterization = (context.task.notes ?? []).some((note) =>
    note.startsWith('characterization: '),
  );
  const reason = unfinished
    ? 'a run exited 0 without a Vitest summary (unfinished, or the file was not collected)'
    : base.status === 0 && !characterization
      ? 'passes on base'
      : head.status !== 0
        ? 'fails on head'
        : undefined;
  return {
    file,
    ok: reason === undefined,
    reason,
    base: { status: base.status, output: trimOutput(base.output) },
    head: { status: head.status, output: trimOutput(head.output) },
  };
}

export const failBeforePassAfterGate: Gate = {
  id: 4,
  name: 'fail before, pass after',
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
    const baseTree = createBaseTree(context, log, files);
    let verdicts: TestVerdict[];
    try {
      verdicts = files.map((file) => judge(context, log, baseTree.dir, file));
    } finally {
      baseTree.remove();
    }
    return {
      id: this.id,
      name: this.name,
      status: verdicts.every((verdict) => verdict.ok) ? 'pass' : 'fail',
      ...commandFields(log),
      details: { tests: verdicts },
    };
  },
};
