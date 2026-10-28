import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { decide } from './protect-tests-hook.ts';

const HOOK = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), 'protect-tests-hook.ts');
const directories: string[] = [];

after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

const base = { toolName: 'Edit', exists: true, exceptions: [] as string[], active: true };

describe('decide', () => {
  it('allows everything when the tree has no .remediation-task', () => {
    assert.equal(decide({ ...base, active: false, filePath: 'a/b.test.ts' }).allow, true);
  });

  it('denies editing an existing test file and names the file', () => {
    const result = decide({ ...base, filePath: 'apps/api/src/x.test.ts' });
    assert.equal(result.allow, false);
    assert.match(result.reason ?? '', /apps\/api\/src\/x\.test\.ts/);
    assert.match(
      result.reason ?? '',
      /protected for remediation executors; return STATUS: BLOCKED if the task needs this change/,
    );
  });

  it('allows creating a new test file', () => {
    const result = decide({ ...base, toolName: 'Write', exists: false, filePath: 'a/new.test.ts' });
    assert.equal(result.allow, true);
  });

  for (const filePath of [
    'apps/api/test/helper.ts',
    'apps/web/src/__tests__/a.ts',
    'apps/web/e2e/login.spec.ts',
  ]) {
    it(`denies existing ${filePath}`, () => {
      assert.equal(decide({ ...base, filePath }).allow, false);
    });
  }

  for (const filePath of [
    '.github/workflows/ci.yml',
    '.config/vitest.ts',
    'scripts/remediation/run.sh',
    'scripts/quality/check.ts',
    'scripts/verify-done.sh',
    'biome.json',
    'docs/development/remediation/tasks.json',
    '.claude/settings.json',
    '.claude/agents/x.md',
  ]) {
    it(`denies ${filePath} even when it does not exist yet`, () => {
      assert.equal(
        decide({ ...base, toolName: 'MultiEdit', exists: false, filePath }).allow,
        false,
      );
    });
  }

  it('lets a protected_exceptions glob allow the path', () => {
    const result = decide({
      ...base,
      filePath: 'apps/api/src/x.test.ts',
      exceptions: ['apps/api/**/*.test.ts'],
    });
    assert.equal(result.allow, true);
  });

  it('allows non-protected source files', () => {
    assert.equal(decide({ ...base, filePath: 'apps/api/src/server.ts' }).allow, true);
  });

  it('ignores other tools', () => {
    assert.equal(decide({ ...base, toolName: 'Read', filePath: 'a.test.ts' }).allow, true);
  });
});

// Git exports GIT_DIR and friends to hook processes (pre-push runs this suite); a test that
// inherits them would `git init` into the repository being pushed.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);

function repo(options: { task?: string; tasks?: object }) {
  const directory = mkdtempSync(path.join(tmpdir(), 'protect-tests-'));
  directories.push(directory);
  spawnSync('git', ['init', '-q', directory], { env: cleanEnv });
  mkdirSync(path.join(directory, 'src'));
  writeFileSync(path.join(directory, 'src/a.test.ts'), '');
  if (options.task) writeFileSync(path.join(directory, '.remediation-task'), `${options.task}\n`);
  if (options.tasks) {
    mkdirSync(path.join(directory, 'docs/development/remediation'), { recursive: true });
    writeFileSync(
      path.join(directory, 'docs/development/remediation/tasks.json'),
      JSON.stringify(options.tasks),
    );
  }
  return directory;
}

function runHook(directory: string, filePath: string, env: NodeJS.ProcessEnv = cleanEnv) {
  const input = JSON.stringify({
    tool_name: 'Edit',
    cwd: directory,
    tool_input: { file_path: filePath },
  });
  return spawnSync(process.execPath, ['--experimental-strip-types', HOOK], {
    input,
    encoding: 'utf8',
    env,
  });
}

describe('hook process', () => {
  it('prints nothing in a tree without .remediation-task', () => {
    const directory = repo({});
    const run = runHook(directory, path.join(directory, 'src/a.test.ts'));
    assert.equal(run.status, 0);
    assert.equal(run.stdout, '');
  });

  it('prints a deny decision for an existing test in an active tree', () => {
    const directory = repo({ task: 'T01' });
    const run = runHook(directory, path.join(directory, 'src/a.test.ts'));
    assert.equal(run.status, 0);
    const output = JSON.parse(run.stdout).hookSpecificOutput;
    assert.equal(output.hookEventName, 'PreToolUse');
    assert.equal(output.permissionDecision, 'deny');
  });

  it('honours protected_exceptions of the task in tasks.json', () => {
    const directory = repo({
      task: 'T01',
      tasks: { tasks: [{ id: 'T01', protected_exceptions: ['src/*.test.ts'] }] },
    });
    assert.equal(runHook(directory, path.join(directory, 'src/a.test.ts')).stdout, '');
  });

  it('resolves the edited file’s own repository when GIT_DIR points at another one', () => {
    const directory = repo({ task: 'T01' });
    const other = repo({});
    const run = runHook(directory, path.join(directory, 'src/a.test.ts'), {
      ...cleanEnv,
      GIT_DIR: path.join(other, '.git'),
      GIT_WORK_TREE: other,
    });
    assert.match(run.stdout, /deny/);
  });

  it('treats a missing task as having no exceptions', () => {
    const directory = repo({
      task: 'T09',
      tasks: { tasks: [{ id: 'T01', protected_exceptions: ['**'] }] },
    });
    assert.match(runHook(directory, path.join(directory, 'src/a.test.ts')).stdout, /deny/);
  });
});
