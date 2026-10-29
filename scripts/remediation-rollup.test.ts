import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { type JsonSchema, validateJsonSchema } from './remediation/json-schema.ts';
import { foldTask, rollupTask } from './remediation/rollup.ts';
import { type StateFile, type Task, TransitionError } from './remediation/state.ts';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const REMEDIATION_DOCS = path.join(REPOSITORY_ROOT, 'docs/development/remediation');
const TASKS_FILE = path.join(REMEDIATION_DOCS, 'tasks.json');
const SCHEMA_FILE = path.join(REMEDIATION_DOCS, 'tasks.schema.json');
const CLI = path.join(REPOSITORY_ROOT, 'scripts/remediation/state.ts');

const directories: string[] = [];

after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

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

/** A task closed by the normal path, with its own merge sha and CI run. */
function doneTask(id: string, parent: string | null, sha: string): Task {
  const closed = task(id, { parent, status: 'done' });
  closed.evidence.merge_sha = sha;
  closed.evidence.ci_run = '18800000001';
  return closed;
}

function state(tasks: Task[]): StateFile {
  return { version: 1, baseline: '33d6699c6', preflight: {}, tasks, discoveries: [] };
}

function find(file: StateFile, id: string): Task | undefined {
  return file.tasks.find((entry) => entry.id === id);
}

function milestone(childStatus: Task['status'] = 'done'): StateFile {
  const open = task('T01.3', { parent: 'T01', status: childStatus });
  return state([
    task('T01'),
    doneTask('T01.1', 'T01', 'aaa1111'),
    task('T02'),
    doneTask('T01.2', 'T01', 'bbb2222'),
    childStatus === 'done' ? doneTask('T01.3', 'T01', 'ccc3333') : open,
  ]);
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPOSITORY_ROOT, encoding: 'utf8' });
}

/** Copies the seeded state into a scratch directory after `prepare` adjusts it. */
function scratchTasksFile(prepare: (file: StateFile) => void): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'remediation-rollup-'));
  directories.push(directory);
  const file = path.join(directory, 'tasks.json');
  const seeded = JSON.parse(readFileSync(TASKS_FILE, 'utf8')) as StateFile;
  prepare(seeded);
  writeFileSync(file, `${JSON.stringify(seeded, null, 2)}\n`);
  return file;
}

function assertSchemaValid(file: string): StateFile {
  const written = JSON.parse(readFileSync(file, 'utf8')) as StateFile;
  const schema = JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')) as JsonSchema;
  assert.deepEqual(validateJsonSchema(schema, written), []);
  return written;
}

describe('rollup', () => {
  it('closes a parent whose children are all done with the last child merge sha', () => {
    const input = milestone();
    const file = rollupTask(input, 'T01', '18800000042');
    const parent = find(file, 'T01');
    assert.equal(parent?.status, 'done');
    assert.equal(parent?.evidence.ci_run, '18800000042');
    assert.equal(parent?.evidence.merge_sha, 'ccc3333');
    assert.deepEqual(parent?.notes, ['rolled up from: T01.1, T01.2, T01.3']);
    assert.equal(find(input, 'T01')?.status, 'todo');
  });

  it('refuses a parent with a child that is not done and names the child', () => {
    assert.throws(
      () => rollupTask(milestone('in_review'), 'T01', '1'),
      (error: unknown) => error instanceof TransitionError && /T01\.3/.test(error.message),
    );
  });

  it('refuses a task without children, a done parent, a bad ci run and an unknown task', () => {
    const closed = rollupTask(milestone(), 'T01', '1');
    for (const [file, id, ciRun, message] of [
      [milestone(), 'T02', '1', /T02 has no subtasks/],
      [closed, 'T01', '2', /cannot roll up T01 from done/],
      [milestone(), 'T01', 'run-1', /ci run id must be digits/],
      [milestone(), 'T09', '1', /unknown task T09/],
    ] as const) {
      assert.throws(() => rollupTask(file, id, ciRun), TransitionError);
      assert.throws(() => rollupTask(file, id, ciRun), message);
    }
  });
});

describe('fold', () => {
  for (const status of ['todo', 'briefed', 'in_progress'] as const) {
    it(`closes a ${status} task absorbed by a done target`, () => {
      const input = state([task('T03.1', { status }), doneTask('T03.2', 'T03', 'ddd4444')]);
      const file = foldTask(input, 'T03.1', 'T03.2');
      const folded = find(file, 'T03.1');
      assert.equal(folded?.status, 'done');
      assert.equal(folded?.evidence.merge_sha, 'ddd4444');
      assert.equal(folded?.evidence.ci_run, '18800000001');
      assert.deepEqual(folded?.notes, ['folded into T03.2']);
      assert.equal(find(input, 'T03.1')?.status, status);
    });
  }

  it('refuses an open target, itself, an unknown target and a task that is already done', () => {
    const file = state([
      task('T03.1'),
      task('T03.2', { status: 'merged' }),
      doneTask('T03.3', 'T03', 'eee5555'),
      doneTask('T03.4', 'T03', 'fff6666'),
    ]);
    for (const [id, intoId, message] of [
      ['T03.1', 'T03.2', /T03\.2 is merged/],
      ['T03.1', 'T03.1', /cannot fold T03\.1 into itself/],
      ['T03.1', 'T03.9', /unknown task T03\.9/],
      ['T03.3', 'T03.4', /cannot fold T03\.3 from done/],
    ] as const) {
      assert.throws(() => foldTask(file, id, intoId), TransitionError);
      assert.throws(() => foldTask(file, id, intoId), message);
    }
  });
});

describe('rollup and fold through the CLI', () => {
  it('rolls up a milestone and writes a schema-valid file', () => {
    let children: string[] = [];
    const file = scratchTasksFile((seeded) => {
      const subtasks = seeded.tasks.filter((entry) => entry.parent === 'T06');
      children = subtasks.map((entry) => entry.id);
      for (const [index, entry] of subtasks.entries()) {
        entry.status = 'done';
        entry.evidence.merge_sha = `abc${index}def`;
        entry.evidence.ci_run = '7';
      }
      const parent = seeded.tasks.find((entry) => entry.id === 'T06');
      if (parent) parent.status = 'todo';
    });
    const result = runCli(['rollup', 'T06', '--ci', '123', '--file', file]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /T06: done/);
    const parent = find(assertSchemaValid(file), 'T06');
    assert.equal(parent?.evidence.ci_run, '123');
    assert.equal(parent?.evidence.merge_sha, `abc${children.length - 1}def`);
    assert.equal(parent?.notes.at(-1), `rolled up from: ${children.join(', ')}`);
  });

  it('folds a subtask into a done target and writes a schema-valid file', () => {
    const file = scratchTasksFile((seeded) => {
      const absorbed = seeded.tasks.find((entry) => entry.id === 'T03.1');
      const target = seeded.tasks.find((entry) => entry.id === 'T03.2');
      if (absorbed) absorbed.status = 'todo';
      if (!target) return;
      target.status = 'done';
      target.evidence.merge_sha = 'abc1234';
      target.evidence.ci_run = '456';
    });
    const result = runCli(['fold', 'T03.1', '--into', 'T03.2', '--file', file]);
    assert.equal(result.status, 0, result.stderr);
    const folded = find(assertSchemaValid(file), 'T03.1');
    assert.equal(folded?.status, 'done');
    assert.equal(folded?.evidence.merge_sha, 'abc1234');
    assert.equal(folded?.evidence.ci_run, '456');
    assert.equal(folded?.notes.at(-1), 'folded into T03.2');
  });

  it('exits 2 when fold has no --into', () => {
    const file = scratchTasksFile(() => {});
    const result = runCli(['fold', 'T03.1', '--file', file]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--into/);
  });
});
