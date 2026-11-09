import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { type JsonSchema, validateJsonSchema } from './remediation/json-schema.ts';
import {
  addDiscovery,
  blockTask,
  checkState,
  markDone,
  markMerged,
  nextTask,
  parseFindingIds,
  recordReview,
  recordVerify,
  type StateFile,
  startTask,
  submitTask,
  type Task,
  TransitionError,
  traceFindings,
} from './remediation/state.ts';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const REMEDIATION_DOCS = path.join(REPOSITORY_ROOT, 'docs/development/remediation');
const TASKS_FILE = path.join(REMEDIATION_DOCS, 'tasks.json');
const FINDINGS_FILE = path.join(REMEDIATION_DOCS, 'findings.md');
const SCHEMA_FILE = path.join(REMEDIATION_DOCS, 'tasks.schema.json');
const CLI = path.join(REPOSITORY_ROOT, 'scripts/remediation/state.ts');
const BIOME = path.join(REPOSITORY_ROOT, 'node_modules/.bin/biome');

const directories: string[] = [];

after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function scratchDirectory() {
  const directory = mkdtempSync(path.join(tmpdir(), 'remediation-state-'));
  directories.push(directory);
  return directory;
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    stage: 'H',
    parent: null,
    depends_on: [],
    risk: 'low',
    executor: { model: 'sonnet-5.5', effort: 'low' },
    allowed_paths: ['scripts/**'],
    protected_exceptions: [],
    diff_budget: { lines: 50, files: 3 },
    sources: [],
    status: 'todo',
    attempts: 0,
    sessions: 0,
    evidence: {
      merge_sha: null,
      ci_run: null,
      verify: null,
      review: null,
      commands: [],
      outputs: [],
    },
    notes: [],
    ...overrides,
  };
}

function state(tasks: Task[]): StateFile {
  return { version: 1, baseline: '33d6699c6', preflight: {}, tasks, discoveries: [] };
}

function statusOf(file: StateFile, id: string) {
  return file.tasks.find((entry) => entry.id === id)?.status;
}

/** Walks one task from `todo` to `merged` through the legal transitions. */
function mergedState(): StateFile {
  let file = state([task('T01')]);
  file = startTask(file, 'T01');
  file = submitTask(file, 'T01');
  file = recordVerify(file, 'T01', { passed: true });
  file = recordReview(file, 'T01', { approve: true });
  return markMerged(file, 'T01', 'abc1234');
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPOSITORY_ROOT, encoding: 'utf8' });
}

/**
 * Copies the state file into a scratch directory, every task reset to `todo` with empty
 * evidence, so CLI tests never touch the repository and do not depend on the programme's
 * live progress.
 */
function scratchTasksFile() {
  const file = path.join(scratchDirectory(), 'tasks.json');
  const pristine = readJson<StateFile>(TASKS_FILE);
  pristine.discoveries = [];
  for (const entry of pristine.tasks) {
    entry.status = 'todo';
    entry.attempts = 0;
    entry.sessions = 0;
    entry.evidence = {
      merge_sha: null,
      ci_run: null,
      verify: null,
      review: null,
      commands: [],
      outputs: [],
    };
  }
  writeFileSync(file, `${JSON.stringify(pristine, null, 2)}\n`);
  return file;
}

describe('state machine transitions', () => {
  it('walks a task from todo to done and records the evidence', () => {
    const file = markDone(mergedState(), 'T01', '18800000001');
    const done = file.tasks[0];
    assert.equal(done?.status, 'done');
    assert.equal(done?.sessions, 1);
    assert.equal(done?.attempts, 0);
    assert.equal(done?.evidence.merge_sha, 'abc1234');
    assert.equal(done?.evidence.ci_run, '18800000001');
    assert.deepEqual(done?.evidence.verify, { passed: true });
    assert.equal(done?.evidence.review?.approved, true);
  });

  it('does not mutate the input state', () => {
    const original = state([task('T01')]);
    startTask(original, 'T01');
    assert.equal(statusOf(original, 'T01'), 'todo');
    assert.equal(original.tasks[0]?.sessions, 0);
  });

  it('starts a briefed task and counts the session', () => {
    const file = startTask(state([task('T01', { status: 'briefed', sessions: 1 })]), 'T01');
    assert.equal(statusOf(file, 'T01'), 'in_progress');
    assert.equal(file.tasks[0]?.sessions, 2);
  });

  it('sends a failed verify back to in_progress and counts the attempt', () => {
    let file = submitTask(startTask(state([task('T01')]), 'T01'), 'T01');
    file = recordVerify(file, 'T01', { passed: false, gate: 'scope' });
    assert.equal(statusOf(file, 'T01'), 'in_progress');
    assert.equal(file.tasks[0]?.attempts, 1);
    assert.deepEqual(file.tasks[0]?.evidence.verify, { passed: false, gate: 'scope' });
  });

  it('keeps an approved task in review until it is merged', () => {
    let file = submitTask(startTask(state([task('T01')]), 'T01'), 'T01');
    file = recordReview(recordVerify(file, 'T01', { passed: true }), 'T01', { approve: true });
    assert.equal(statusOf(file, 'T01'), 'in_review');
    assert.equal(file.tasks[0]?.evidence.review?.approved, true);
  });

  it('allows two change requests, then escalates on the third', () => {
    let file = recordVerify(submitTask(startTask(state([task('T01')]), 'T01'), 'T01'), 'T01', {
      passed: true,
    });
    for (const round of [1, 2]) {
      file = recordReview(file, 'T01', { changes: `round ${round}` });
      assert.equal(statusOf(file, 'T01'), 'changes_requested');
      file = startTask(file, 'T01');
      file = recordVerify(submitTask(file, 'T01'), 'T01', { passed: true });
    }
    file = recordReview(file, 'T01', { changes: 'round 3' });
    assert.equal(statusOf(file, 'T01'), 'escalated');
    assert.deepEqual(file.tasks[0]?.evidence.review?.findings, ['round 1', 'round 2', 'round 3']);
    assert.equal(file.tasks[0]?.evidence.review?.rounds, 3);
  });

  it('restarts a task after changes are requested, after escalation and after a block', () => {
    for (const status of ['changes_requested', 'escalated', 'blocked'] as const) {
      const file = startTask(state([task('T01', { status })]), 'T01');
      assert.equal(statusOf(file, 'T01'), 'in_progress');
    }
  });

  it('blocks a task with an owner-only reason recorded in its notes', () => {
    const file = blockTask(
      state([task('T01', { status: 'in_progress' })]),
      'T01',
      'needs the owner password',
    );
    assert.equal(statusOf(file, 'T01'), 'blocked');
    assert.deepEqual(file.tasks[0]?.notes, ['blocked: needs the owner password']);
  });
});

describe('state machine refusals', () => {
  const refusals: Array<[string, () => unknown, RegExp]> = [
    ['start of an unknown task', () => startTask(state([]), 'T99'), /unknown task T99/],
    [
      'start of a task already in progress',
      () => startTask(state([task('T01', { status: 'in_progress' })]), 'T01'),
      /cannot start T01 from in_progress/,
    ],
    [
      'start of a done task',
      () => startTask(state([task('T01', { status: 'done' })]), 'T01'),
      /cannot start T01 from done/,
    ],
    [
      'submit of a todo task',
      () => submitTask(state([task('T01')]), 'T01'),
      /cannot submit T01 from todo/,
    ],
    [
      'verify of a task that was not submitted',
      () => recordVerify(state([task('T01', { status: 'in_progress' })]), 'T01', { passed: true }),
      /cannot verify T01 from in_progress/,
    ],
    [
      'verify result without a boolean passed field',
      () => recordVerify(state([task('T01', { status: 'verifying' })]), 'T01', { passed: 'yes' }),
      /verify result must be an object with a boolean "passed"/,
    ],
    [
      'review of a task that is not in review',
      () => recordReview(state([task('T01', { status: 'verifying' })]), 'T01', { approve: true }),
      /cannot review T01 from verifying/,
    ],
    [
      'change request without text',
      () => recordReview(state([task('T01', { status: 'in_review' })]), 'T01', { changes: '  ' }),
      /change request needs a non-empty text/,
    ],
    [
      'merge without an approved review',
      () => markMerged(state([task('T01', { status: 'in_review' })]), 'T01', 'abc1234'),
      /cannot mark T01 merged without an approved review/,
    ],
    [
      'merge of a task that is not in review',
      () => markMerged(state([task('T01', { status: 'verifying' })]), 'T01', 'abc1234'),
      /cannot mark T01 merged from verifying/,
    ],
    [
      'merge with a malformed sha',
      () => {
        let file = recordVerify(submitTask(startTask(state([task('T01')]), 'T01'), 'T01'), 'T01', {
          passed: true,
        });
        file = recordReview(file, 'T01', { approve: true });
        return markMerged(file, 'T01', 'not-a-sha');
      },
      /merge sha must be 7 to 40 hex characters/,
    ],
    [
      'done from in_review',
      () => markDone(state([task('T01', { status: 'in_review' })]), 'T01', '123'),
      /cannot mark T01 done from in_review/,
    ],
    [
      'done without a passed verify record',
      () => {
        const file = mergedState();
        const merged = file.tasks[0];
        if (merged) merged.evidence.verify = { passed: false };
        return markDone(file, 'T01', '123');
      },
      /cannot mark T01 done without a passed verify record/,
    ],
    [
      'done without an approved review',
      () => {
        const file = mergedState();
        const merged = file.tasks[0];
        if (merged) merged.evidence.review = { approved: false, rounds: 1, findings: ['x'] };
        return markDone(file, 'T01', '123');
      },
      /cannot mark T01 done without an approved review/,
    ],
    [
      'done without a merge sha',
      () => {
        const file = mergedState();
        const merged = file.tasks[0];
        if (merged) merged.evidence.merge_sha = null;
        return markDone(file, 'T01', '123');
      },
      /cannot mark T01 done without a merge sha/,
    ],
    [
      'done without a ci run id',
      () => markDone(mergedState(), 'T01', ''),
      /ci run id must be digits/,
    ],
    [
      'block of a done task',
      () => blockTask(state([task('T01', { status: 'done' })]), 'T01', 'owner'),
      /cannot block T01 from done/,
    ],
    [
      'block without a reason',
      () => blockTask(state([task('T01')]), 'T01', ''),
      /block needs a non-empty reason/,
    ],
  ];

  for (const [name, action, message] of refusals) {
    it(`refuses ${name}`, () => {
      assert.throws(action, (error: unknown) => {
        assert.ok(
          error instanceof TransitionError,
          `expected TransitionError, got ${String(error)}`,
        );
        assert.match(error.message, message);
        return true;
      });
    });
  }
});

describe('next', () => {
  it('returns the first todo task whose dependencies are all done', () => {
    const file = state([
      task('H01', { status: 'done' }),
      task('H02', { status: 'in_progress', depends_on: ['H01'] }),
      task('H03', { depends_on: ['H02'] }),
      task('H04', { depends_on: ['H01'] }),
      task('H05', { depends_on: ['H01'] }),
    ]);
    assert.equal(nextTask(file)?.id, 'H04');
  });

  it('skips tasks that are not todo even when their dependencies are done', () => {
    const file = state([
      task('H01', { status: 'briefed' }),
      task('H02', { status: 'blocked' }),
      task('H03'),
    ]);
    assert.equal(nextTask(file)?.id, 'H03');
  });

  it('returns nothing when every todo task waits on an unfinished dependency', () => {
    const file = state([task('H01', { status: 'merged' }), task('H02', { depends_on: ['H01'] })]);
    assert.equal(nextTask(file), undefined);
  });
});

describe('discoveries', () => {
  it('numbers discoveries D-001, D-002 in order', () => {
    let file = addDiscovery(
      state([]),
      { severity: 'high', where: 'apps/api/src/x.ts', text: 'first' },
      '2026-10-28',
    );
    file = addDiscovery(
      file,
      { severity: 'low', where: 'docs/a.md', text: 'second' },
      '2026-10-29',
    );
    assert.deepEqual(file.discoveries, [
      {
        id: 'D-001',
        severity: 'high',
        where: 'apps/api/src/x.ts',
        text: 'first',
        date: '2026-10-28',
        status: 'open',
      },
      {
        id: 'D-002',
        severity: 'low',
        where: 'docs/a.md',
        text: 'second',
        date: '2026-10-29',
        status: 'open',
      },
    ]);
  });

  it('refuses an unknown severity and an empty text', () => {
    assert.throws(
      () => addDiscovery(state([]), { severity: 'urgent', where: 'x', text: 't' }, '2026-10-28'),
      /severity must be one of critical, high, medium, low/,
    );
    assert.throws(
      () => addDiscovery(state([]), { severity: 'low', where: 'x', text: '' }, '2026-10-28'),
      /discovery needs a non-empty --where and --text/,
    );
  });
});

describe('finding traceability', () => {
  it('parses A-*, K-* and issue ids from the first cell of table rows only', () => {
    const markdown = [
      '| ID | Finding | Task |',
      '|---|---|---|',
      '| A-API-1 | Routes are the service layer | T30 |',
      '| K-CC | 179 functions | T29–T33 |',
      '| Issue | Task | Note |',
      '| #171, #181, #184 | Y | combat |',
      '| #152 | T11 | |',
      'Prose mentioning A-API-9 and #999 is not a row.',
      '| T01 | not a finding id | x |',
    ].join('\n');
    assert.deepEqual(parseFindingIds(markdown), [
      'A-API-1',
      'K-CC',
      '#171',
      '#181',
      '#184',
      '#152',
    ]);
  });

  it('reports finding ids that no task lists in its sources', () => {
    const file = state([task('T30', { sources: ['A-API-1'] }), task('T11', { sources: ['#152'] })]);
    assert.deepEqual(traceFindings(file, ['A-API-1', '#152', 'K-CC']), ['K-CC']);
  });

  it('traces every finding of the catalogue to a seeded task', () => {
    const ids = parseFindingIds(readFileSync(FINDINGS_FILE, 'utf8'));
    assert.ok(ids.length > 150, `expected the full catalogue, parsed ${ids.length} ids`);
    assert.deepEqual(traceFindings(readJson<StateFile>(TASKS_FILE), ids), []);
  });
});

describe('seeded state file', () => {
  const schema = readJson<JsonSchema>(SCHEMA_FILE);
  const seeded = readJson<StateFile>(TASKS_FILE);

  it('matches tasks.schema.json', () => {
    assert.deepEqual(validateJsonSchema(schema, seeded), []);
  });

  it('passes the referential checks (unique ids, known dependencies and parents, no cycles)', () => {
    assert.deepEqual(checkState(seeded), []);
  });

  it('seeds every milestone and listed subtask with the default diff budget', () => {
    const ids = seeded.tasks.map((entry) => entry.id);
    for (const id of [
      'H01',
      'H08',
      'T01.1',
      'T06.4',
      'T10',
      'T23b',
      'T23c',
      'T23d',
      'T49',
      'Y1',
      'Y5',
      'Z0',
      'Z5',
    ]) {
      assert.ok(ids.includes(id), `missing ${id}`);
    }
    for (let number = 1; number <= 49; number += 1) {
      assert.ok(
        ids.includes(`T${String(number).padStart(2, '0')}`),
        `missing milestone T${number}`,
      );
    }
    // A larger budget is the orchestrator's recorded decision: a `budget: <reason>` note.
    for (const entry of seeded.tasks) {
      if ((entry.notes ?? []).some((note) => note.startsWith('budget: '))) continue;
      assert.deepEqual(entry.diff_budget, { lines: 50, files: 3 }, entry.id);
    }
  });

  it('records the pre-flight answers', () => {
    assert.equal(seeded.baseline, '33d6699c6');
    for (const key of ['P1', 'P2', 'P3a', 'P3b', 'P3c', 'P3d', 'P3e', 'P4', 'P5', 'P7', 'P8']) {
      assert.equal((seeded.preflight[key] as { answer: string }).answer, 'default', key);
    }
    assert.equal(
      (seeded.preflight.P6 as { answer: string }).answer,
      'unset: no ceiling, cost reported per stage',
    );
  });
});

describe('tasks.schema.json', () => {
  const schema = readJson<JsonSchema>(SCHEMA_FILE);

  it('rejects a task without allowed_paths', () => {
    const entry: Partial<Task> = task('T01');
    delete entry.allowed_paths;
    const errors = validateJsonSchema(schema, state([entry as Task]));
    assert.ok(
      errors.some((error) => error.includes('/tasks/0') && error.includes('allowed_paths')),
      errors.join('\n'),
    );
  });

  it('rejects an unknown status, an unknown property and a malformed id', () => {
    const file = state([
      task('T01', { status: 'finished' as Task['status'] }),
      { ...task('T02'), owner: 'me' } as Task,
      task('task-3'),
    ]);
    const errors = validateJsonSchema(schema, file);
    assert.ok(
      errors.some((error) => error.startsWith('/tasks/0/status')),
      errors.join('\n'),
    );
    assert.ok(
      errors.some((error) => error.startsWith('/tasks/1') && error.includes('owner')),
      errors.join('\n'),
    );
    assert.ok(
      errors.some((error) => error.startsWith('/tasks/2/id')),
      errors.join('\n'),
    );
  });

  it('rejects a state file with a duplicate id or a dangling dependency through checkState', () => {
    const errors = checkState(
      state([
        task('T01'),
        task('T01'),
        task('T02', { depends_on: ['T99'] }),
        task('T03', { parent: 'T98' }),
      ]),
    );
    assert.deepEqual(errors, [
      'duplicate task id T01',
      'T02 depends on unknown task T99',
      'T03 has unknown parent T98',
    ]);
  });

  it('rejects a diff budget above the default unless a `budget: <reason>` note records it', () => {
    const larger = { lines: 175, files: 22 };
    const errors = checkState(
      state([
        task('T01', { diff_budget: larger }),
        task('T02', { diff_budget: larger, notes: ['retroactive: sized to the diff'] }),
        task('T03', { diff_budget: larger, notes: ['budget: sized to the shipped diff'] }),
        task('T04'),
      ]),
    );
    assert.deepEqual(errors, [
      'T01 has a diff budget above 50 lines / 3 files and no `budget: <reason>` note',
      'T02 has a diff budget above 50 lines / 3 files and no `budget: <reason>` note',
    ]);
  });

  it('rejects a dependency cycle', () => {
    const errors = checkState(
      state([task('T01', { depends_on: ['T02'] }), task('T02', { depends_on: ['T01'] })]),
    );
    assert.deepEqual(errors, ['dependency cycle through T01']);
  });
});

describe('state.ts CLI', () => {
  it('lists every milestone', () => {
    const result = runCli(['list', '--file', scratchTasksFile()]);
    assert.equal(result.status, 0, result.stderr);
    for (const id of ['H01', 'H08', 'T01', 'T23d', 'T49', 'Y1', 'Z5']) {
      assert.match(result.stdout, new RegExp(`^${id}\\s+todo\\s`, 'm'));
    }
  });

  it('prints the next ready task of the seeded file', () => {
    const result = runCli(['next', '--file', scratchTasksFile()]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^H01\.1\s/);
  });

  it('exits 0 on trace over the seeded data and 1 with the missing id on a scratch finding', () => {
    const passing = runCli(['trace']);
    assert.equal(passing.status, 0, passing.stderr);
    assert.match(passing.stdout, /every finding id is covered/);

    const findings = path.join(scratchDirectory(), 'findings.md');
    writeFileSync(
      findings,
      `${readFileSync(FINDINGS_FILE, 'utf8')}\n| A-SCRATCH-1 | scratch | none |\n`,
    );
    const failing = runCli(['trace', '--findings', findings]);
    assert.equal(failing.status, 1);
    assert.match(failing.stderr, /A-SCRATCH-1/);
  });

  it('writes a transition atomically and leaves no temporary file behind', () => {
    const file = scratchTasksFile();
    const result = runCli(['start', 'H01.1', '--file', file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readJson<StateFile>(file).tasks.find((entry) => entry.id === 'H01.1')?.status,
      'in_progress',
    );
    assert.deepEqual(readdirSync(path.dirname(file)), ['tasks.json']);
  });

  it('writes the state in the repository Biome format, so the pre-commit check stays clean', () => {
    const file = scratchTasksFile();
    assert.equal(runCli(['start', 'H01.1', '--file', file]).status, 0);
    const written = readFileSync(file, 'utf8');
    const formatted = spawnSync(BIOME, ['format', '--stdin-file-path', 'tasks.json'], {
      cwd: REPOSITORY_ROOT,
      input: written,
      encoding: 'utf8',
    });
    assert.equal(formatted.status, 0, formatted.stderr);
    assert.equal(formatted.stdout, written);
  });

  it('keeps writing a state file larger than Biome’s default 1 MiB size limit', () => {
    const file = scratchTasksFile();
    const state = readJson<StateFile>(file);
    state.tasks[0]?.notes.push('x'.repeat(1_200_000));
    writeFileSync(file, JSON.stringify(state, null, 2));
    const result = runCli(['start', 'H01.1', '--file', file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readJson<StateFile>(file).tasks.find((entry) => entry.id === 'H01.1')?.status,
      'in_progress',
    );
  });

  it('refuses to write when Biome skips the state for its size, and leaves the file unchanged', () => {
    const file = scratchTasksFile();
    const state = readJson<StateFile>(file);
    state.tasks[0]?.notes.push('x'.repeat(9_000_000));
    writeFileSync(file, JSON.stringify(state, null, 2));
    const before = readFileSync(file, 'utf8');
    const result = runCli(['start', 'H01.1', '--file', file]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /biome format returned nothing/);
    assert.equal(readFileSync(file, 'utf8'), before);
  });

  it('exits 2 with a message on an illegal transition and leaves the file unchanged', () => {
    const file = scratchTasksFile();
    const before = readFileSync(file, 'utf8');
    const result = runCli(['done', 'H01', '--ci', '123', '--file', file]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /cannot mark H01 done from todo/);
    assert.equal(readFileSync(file, 'utf8'), before);
  });

  it('records a verify result from a JSON file', () => {
    const file = scratchTasksFile();
    const resultFile = path.join(path.dirname(file), 'verify.json');
    writeFileSync(resultFile, JSON.stringify({ passed: true, gates: 11 }));
    for (const args of [
      ['start', 'H01.1'],
      ['submit', 'H01.1'],
      ['verify', 'H01.1', '--result', resultFile],
    ]) {
      const result = runCli([...args, '--file', file]);
      assert.equal(result.status, 0, result.stderr);
    }
    const verified = readJson<StateFile>(file).tasks.find((entry) => entry.id === 'H01.1');
    assert.equal(verified?.status, 'in_review');
    assert.deepEqual(verified?.evidence.verify, { passed: true, gates: 11 });
  });

  it('adds a discovery with the next D-NNN id', () => {
    const file = scratchTasksFile();
    const result = runCli([
      'discover',
      '--severity',
      'medium',
      '--where',
      'docs/README.md',
      '--text',
      'stale link',
      '--file',
      file,
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /D-001/);
    assert.equal(readJson<StateFile>(file).discoveries[0]?.text, 'stale link');
  });

  it('exits 2 with usage on an unknown command or a missing option', () => {
    assert.equal(runCli(['frobnicate']).status, 2);
    const missing = runCli(['merged', 'H01']);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /--sha/);
  });
});
