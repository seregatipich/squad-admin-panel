import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { CommandRunner, Gate, GateResult, TaskSpec } from './remediation/gates/context.ts';
import { TOOL_ROOT } from './remediation/gates/context.ts';
import { diffBudgetGate } from './remediation/gates/diff-budget.ts';
import { diffCoverageGate } from './remediation/gates/diff-coverage.ts';
import { failBeforePassAfterGate } from './remediation/gates/fail-before-pass-after.ts';
import { flakeGate } from './remediation/gates/flake.ts';
import { mutationGate } from './remediation/gates/mutation.ts';
import { protectedPathsGate } from './remediation/gates/protected-paths.ts';
import { ratchetGate } from './remediation/gates/ratchet.ts';
import { scopeGate } from './remediation/gates/scope.ts';
import { secretsGate } from './remediation/gates/secrets.ts';
import { staticChecksGate } from './remediation/gates/static-checks.ts';
import { testIntegrityGate } from './remediation/gates/test-integrity.ts';
import { recordVerify, type StateFile, type Task } from './remediation/state.ts';
import { verifyTask } from './remediation/verify-task.ts';

// Git exports GIT_DIR and friends to hook processes (pre-push runs this suite); fixture commands
// that inherit them would write into the repository being pushed.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);
const TSX = path.join(TOOL_ROOT, 'node_modules/.bin/tsx');
const VERIFY_TASK = path.join(TOOL_ROOT, 'scripts/remediation/verify-task.ts');
const TASK: TaskSpec = {
  id: 'T99',
  allowed_paths: ['**'],
  protected_exceptions: [],
  diff_budget: { lines: 50, files: 3 },
};
const directories: string[] = [];

after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'verify-task-test-'));
  directories.push(directory);
  return directory;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv }).trim();
}

/** Writes files (`null` deletes one). */
function writeFiles(root: string, files: Record<string, string | null>): void {
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(root, file);
    if (text === null) {
      rmSync(target);
      continue;
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
}

/** A repository with `base` committed on branch `base` and `head` on top of it on `work`. */
function fixture(
  base: Record<string, string | null>,
  head: Record<string, string | null>,
  setup?: (root: string) => void,
): string {
  const root = temporaryDirectory();
  git(root, ['init', '-q', '-b', 'base']);
  git(root, ['config', 'user.email', 'fixture@verify-task.test']);
  git(root, ['config', 'user.name', 'fixture']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  writeFiles(root, base);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'base']);
  git(root, ['switch', '-q', '-c', 'work']);
  writeFiles(root, head);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'head']);
  setup?.(root);
  return root;
}

function check(
  gate: Gate,
  root: string,
  task: Partial<TaskSpec> = {},
  runner?: CommandRunner,
): GateResult {
  const result = verifyTask({
    root,
    task: { ...TASK, ...task },
    baseRef: 'base',
    headRef: 'HEAD',
    gates: [gate],
    runner,
  });
  const [gateResult] = result.gates;
  assert.ok(gateResult);
  return gateResult;
}

function lines(count: number, prefix = 'line'): string {
  return Array.from(
    { length: count },
    (_, index) => `export const ${prefix}${index} = ${index};\n`,
  ).join('');
}

const NODE_TEST = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\n";

// The fixture package borrows the Vitest + coverage-v8 install of shared-config.
const linkVitest = (root: string) =>
  symlinkSync(
    path.join(TOOL_ROOT, 'packages/shared-config/node_modules'),
    path.join(root, 'packages/demo/node_modules'),
  );

// D-013: a global setup awaiting a promise that never settles (in the API suite, a query to a
// test database removed mid-migration) drains Vitest's event loop, so it exits 0 after the
// banner, with no summary and no coverage report.
const stallingSetup = (body: string) => ({
  'packages/demo/vitest.config.ts': `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { globalSetup: ['./test/global-setup.ts'] } });
`,
  'packages/demo/test/global-setup.ts': `import { existsSync, writeFileSync } from 'node:fs';
export default async function () {
  ${body}
}
`,
});

describe('gate 1: scope', () => {
  it('fails on a file outside allowed_paths and passes inside them', () => {
    const outside = check(scopeGate, fixture({}, { 'src/a.ts': 'a', 'other/b.ts': 'b' }), {
      allowed_paths: ['src/**'],
    });
    assert.equal(outside.status, 'fail');
    assert.deepEqual(outside.details?.outside, ['other/b.ts']);
    const inside = check(scopeGate, fixture({}, { 'src/a.ts': 'a' }), {
      allowed_paths: ['src/**'],
    });
    assert.equal(inside.status, 'pass');
  });
});

describe('gate 2: protected paths', () => {
  const base = { 'pkg/test/a.test.ts': "it('a', () => expect(1).toBe(1));\n" };

  it('fails on an edit of an existing test or a protected file, unless excepted', () => {
    const edited = fixture(base, { 'pkg/test/a.test.ts': "it('a', () => {});\n" });
    assert.equal(check(protectedPathsGate, edited).status, 'fail');
    assert.equal(
      check(protectedPathsGate, edited, { protected_exceptions: ['pkg/test/**'] }).status,
      'pass',
    );
    const workflow = check(protectedPathsGate, fixture({}, { '.github/workflows/ci.yml': 'x' }));
    assert.deepEqual(workflow.details?.touched, ['.github/workflows/ci.yml']);
  });

  it('fails on a changed coverage threshold', () => {
    const config = (lines: number) =>
      `export default { test: { coverage: { thresholds: { lines: ${lines} } } } };\n`;
    const lowered = check(
      protectedPathsGate,
      fixture({ 'pkg/vitest.config.ts': config(100) }, { 'pkg/vitest.config.ts': config(80) }),
      { protected_exceptions: ['pkg/vitest.config.ts'] },
    );
    assert.equal(lowered.status, 'pass', 'an exception covers the threshold too');
    const unexcepted = check(
      protectedPathsGate,
      fixture({ 'pkg/vitest.config.ts': config(100) }, { 'pkg/vitest.config.ts': config(80) }),
    );
    assert.deepEqual(unexcepted.details?.coverageThresholdChanges, ['pkg/vitest.config.ts']);
  });

  it('passes on a new test file', () => {
    const added = fixture(base, { 'pkg/test/b.test.ts': "it('b', () => expect(2).toBe(2));\n" });
    assert.equal(check(protectedPathsGate, added).status, 'pass');
  });

  it('tells a new test file from an existing one under a Next.js [id] route (D-017)', () => {
    const route = 'app/(dashboard)/servers/[id]';
    const existing = { [`${route}/a.test.tsx`]: "it('a', () => expect(1).toBe(1));\n" };
    const added = fixture(existing, { [`${route}/b.test.tsx`]: "it('b', () => {});\n" });
    assert.equal(check(protectedPathsGate, added).status, 'pass');
    const edited = fixture(existing, { [`${route}/a.test.tsx`]: "it('a', () => {});\n" });
    assert.deepEqual(check(protectedPathsGate, edited).details?.touched, [`${route}/a.test.tsx`]);
  });
});

describe('gate 3: test integrity', () => {
  const existing = "it('a', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n";
  const base = { 'pkg/test/a.test.ts': existing };

  it('fails on a deleted pre-existing test', () => {
    const result = check(testIntegrityGate, fixture(base, { 'pkg/test/a.test.ts': null }));
    assert.equal(result.status, 'fail');
    assert.match(String(result.details?.violations), /deleted test pkg\/test\/a.test.ts/);
  });

  it('fails on a new .skip, .only or .todo', () => {
    for (const marker of ['skip', 'only', 'todo']) {
      const added = fixture(base, { 'pkg/test/b.test.ts': `it.${marker}('b', () => {});\n` });
      assert.equal(check(testIntegrityGate, added).status, 'fail', marker);
    }
  });

  it('fails on fewer assertions in a pre-existing test file', () => {
    const weaker = fixture(base, {
      'pkg/test/a.test.ts': "it('a', () => {\n  expect(1).toBe(1);\n});\n",
    });
    assert.equal(check(testIntegrityGate, weaker).status, 'fail');
  });

  it('allows a removal listed in protected_exceptions and passes a stronger test', () => {
    const removed = fixture(base, { 'pkg/test/a.test.ts': null });
    const excepted = check(testIntegrityGate, removed, { protected_exceptions: ['pkg/test/**'] });
    assert.equal(excepted.status, 'pass');
    assert.deepEqual(excepted.details?.excepted, ['pkg/test/a.test.ts']);
    const stronger = fixture(base, {
      'pkg/test/a.test.ts': existing.replace('});\n', '  expect(3).toBe(3);\n});\n'),
    });
    assert.equal(check(testIntegrityGate, stronger).status, 'pass');
  });

  it('excepts a literal Next.js route path, brackets and parentheses included', () => {
    const page = 'apps/web/src/app/(dashboard)/clans/[id]/page.test.tsx';
    const removed = fixture({ [page]: existing }, { [page]: null });
    const result = check(testIntegrityGate, removed, { protected_exceptions: [page] });
    assert.equal(result.status, 'pass');
    assert.deepEqual(result.details?.excepted, [page]);
  });
});

describe('gate 4: fail before, pass after', () => {
  const base = {
    'scripts/math.ts': 'export const add = (a: number, b: number): number => a + b;\n',
  };

  it('fails on a new test that already passes on base', () => {
    const result = check(
      failBeforePassAfterGate,
      fixture(base, {
        'scripts/math.test.ts': `${NODE_TEST}import { add } from './math.ts';\ntest('add', () => assert.equal(add(1, 2), 3));\n`,
      }),
    );
    assert.equal(result.status, 'fail');
    const [verdict] = result.details?.tests as Array<{ reason: string; base: { status: number } }>;
    assert.equal(verdict?.reason, 'passes on base');
    assert.equal(verdict?.base.status, 0);
  });

  it('accepts a new test that passes on base for a task noted `characterization:`', () => {
    const root = fixture(base, {
      'scripts/math.test.ts': `${NODE_TEST}import { add } from './math.ts';\ntest('add', () => assert.equal(add(1, 2), 3));\n`,
    });
    const noted = check(failBeforePassAfterGate, root, {
      notes: ['characterization: pins what the code does today before T12.2 replaces it'],
    });
    assert.equal(noted.status, 'pass', JSON.stringify(noted.details));
    const unrelated = check(failBeforePassAfterGate, root, { notes: ['budget: larger'] });
    assert.equal(unrelated.status, 'fail');
  });

  it('still fails a characterization test that fails on head', () => {
    const root = fixture(base, {
      'scripts/math.test.ts': `${NODE_TEST}import { add } from './math.ts';\ntest('add', () => assert.equal(add(1, 2), 4));\n`,
    });
    const result = check(failBeforePassAfterGate, root, {
      notes: ['characterization: pins what the code does today'],
    });
    assert.equal(result.status, 'fail');
    const [verdict] = result.details?.tests as Array<{ reason: string }>;
    assert.equal(verdict?.reason, 'fails on head');
  });

  it('passes a regression test that fails on base, keeps both outputs and removes the base tree', () => {
    const root = fixture(base, {
      'scripts/math.ts': `${base['scripts/math.ts']}export const sub = (a: number, b: number): number => a - b;\n`,
      'scripts/sub.test.ts': `${NODE_TEST}import * as math from './math.ts';\ntest('sub', () => assert.equal(math.sub(3, 1), 2));\n`,
    });
    const result = check(failBeforePassAfterGate, root);
    assert.equal(result.status, 'pass', JSON.stringify(result.details));
    const [verdict] = result.details?.tests as Array<{
      base: { status: number; output: string };
      head: { status: number };
    }>;
    assert.notEqual(verdict?.base.status, 0);
    assert.match(verdict?.base.output ?? '', /not a function/);
    assert.equal(verdict?.head.status, 0);
    assert.equal(git(root, ['worktree', 'list']).split('\n').length, 1);
  });

  it('fails a new Vitest test whose head run exits 0 without finishing (D-015)', () => {
    const root = fixture(
      {
        'packages/demo/package.json': '{ "name": "@fx/demo", "private": true, "type": "module" }\n',
      },
      {
        ...stallingSetup('await new Promise(() => {});'),
        'packages/demo/test/stall.test.ts':
          "import { expect, it } from 'vitest';\nit('runs', () => expect(1).toBe(1));\n",
      },
      linkVitest,
    );
    const result = check(failBeforePassAfterGate, root);
    assert.equal(result.status, 'fail', JSON.stringify(result.details));
    const [verdict] = result.details?.tests as Array<{ reason: string; head: { status: number } }>;
    assert.equal(verdict?.head.status, 0);
    assert.equal(
      verdict?.reason,
      'a run exited 0 without a Vitest summary (unfinished, or the file was not collected)',
    );
  });
});

describe('gate 5: no flakiness', () => {
  /** A test that counts its runs in `counter` and fails on run `failOn` (0 = never). */
  const counted = (counter: string, failOn: number) =>
    `${NODE_TEST}import { existsSync, readFileSync, writeFileSync } from 'node:fs';
test('counted', () => {
  const run = (existsSync(${JSON.stringify(counter)}) ? Number(readFileSync(${JSON.stringify(counter)}, 'utf8')) : 0) + 1;
  writeFileSync(${JSON.stringify(counter)}, String(run));
  assert.notEqual(run, ${failOn});
});
`;

  it('fails on a test that fails one run of three', () => {
    const counter = path.join(temporaryDirectory(), 'runs');
    const result = check(flakeGate, fixture({}, { 'scripts/flaky.test.ts': counted(counter, 2) }));
    assert.equal(result.status, 'fail');
    assert.deepEqual(result.details?.failures, [
      { file: 'scripts/flaky.test.ts', run: 2, reason: 'failed on run 2 of 3' },
    ]);
  });

  it('passes a stable test after three runs', () => {
    const counter = path.join(temporaryDirectory(), 'runs');
    const result = check(flakeGate, fixture({}, { 'scripts/stable.test.ts': counted(counter, 0) }));
    assert.equal(result.status, 'pass');
    assert.equal(readFileSync(counter, 'utf8'), '3');
  });

  it('fails a Vitest run that exits 0 without finishing, and passes a finished one (D-015)', () => {
    const demo = {
      'packages/demo/package.json': '{ "name": "@fx/demo", "private": true, "type": "module" }\n',
      'packages/demo/test/stall.test.ts':
        "import { expect, it } from 'vitest';\nit('runs', () => expect(1).toBe(1));\n",
    };
    const stalled = check(
      flakeGate,
      fixture({}, { ...demo, ...stallingSetup('await new Promise(() => {});') }, linkVitest),
    );
    assert.equal(stalled.status, 'fail');
    assert.deepEqual(stalled.details?.failures, [
      {
        file: 'packages/demo/test/stall.test.ts',
        run: 1,
        reason: 'exited 0 without a Vitest summary on run 1 of 3',
      },
    ]);
    const finished = check(flakeGate, fixture({}, demo, linkVitest));
    assert.equal(finished.status, 'pass', JSON.stringify(finished.details));
  });
});

describe('gate 6: diff budget', () => {
  it('fails on 60 non-test lines and on 4 production files', () => {
    const big = check(diffBudgetGate, fixture({}, { 'src/big.ts': lines(60) }));
    assert.equal(big.status, 'fail');
    assert.equal(big.details?.lines, 60);
    const spread = Object.fromEntries(
      ['a', 'b', 'c', 'd'].map((name) => [`src/${name}.ts`, lines(1)]),
    );
    const wide = check(diffBudgetGate, fixture({}, spread));
    assert.equal(wide.status, 'fail');
    assert.equal((wide.details?.productionFiles as string[]).length, 4);
  });

  it('passes a pure deletion of 200 lines and does not count tests or docs', () => {
    const deletion = fixture(
      { 'src/huge.ts': lines(150), 'src/keep.ts': lines(100) },
      { 'src/huge.ts': null, 'src/keep.ts': lines(50) },
    );
    const deleted = check(diffBudgetGate, deletion);
    assert.equal(deleted.status, 'pass');
    assert.equal(deleted.details?.lines, 0);
    const tested = fixture(
      {},
      {
        'src/one.ts': lines(10),
        'src/one.test.ts': lines(100),
        'docs/one.md': '# one\n'.repeat(100),
      },
    );
    assert.equal(
      check(diffBudgetGate, tested, { diff_budget: { lines: 10, files: 1 } }).status,
      'pass',
    );
  });
  it('counts a block moved between production files once, re-indented or not', () => {
    const indented = lines(60)
      .split('\n')
      .map((line) => (line ? `  ${line}` : line))
      .join('\n');
    const moved = fixture(
      { 'src/old.ts': lines(60), 'src/other.ts': lines(30, 'other') },
      {
        'src/old.ts': null,
        'src/new.ts': indented,
        'src/other.ts': `${lines(30, 'other')}${lines(10, 'fresh')}`,
      },
    );
    const result = check(diffBudgetGate, moved);
    assert.equal(result.status, 'pass');
    assert.equal(result.details?.lines, 10);
    assert.equal(result.details?.moved, 60);
  });
});

describe('gate 7: typecheck and biome (stubbed runner)', () => {
  const base = {
    'package.json': JSON.stringify({ name: 'fx', scripts: { 'typecheck:scripts': 'tsc' } }),
    'packages/demo/package.json': JSON.stringify({
      name: '@fx/demo',
      scripts: { typecheck: 'tsc' },
    }),
  };
  const head = {
    'packages/demo/src/x.ts': 'export const x = 1;\n',
    'scripts/tool.ts': 'export const y = 2;\n',
    'apps/bridge/main.go': 'package main\n',
  };

  function stub(failOn?: string): { runner: CommandRunner; calls: string[] } {
    const calls: string[] = [];
    const runner: CommandRunner = (argv) => {
      calls.push(argv.join(' '));
      return { status: failOn && argv.includes(failOn) ? 2 : 0, output: `ran ${argv[0]}` };
    };
    return { runner, calls };
  }

  it('runs typecheck, biome and go for what changed and fails when one fails', () => {
    const root = fixture(base, head);
    const passing = stub();
    assert.equal(check(staticChecksGate, root, {}, passing.runner).status, 'pass');
    assert.deepEqual(passing.calls, [
      'pnpm turbo run typecheck --filter=@fx/demo',
      'pnpm run typecheck:scripts',
      'pnpm exec biome check --no-errors-on-unmatched packages/demo/src/x.ts scripts/tool.ts',
      'go vet ./...',
      'go test -race -count=1 ./...',
    ]);
    const failing = check(staticChecksGate, root, {}, stub('turbo').runner);
    assert.equal(failing.status, 'fail');
    assert.match(failing.output ?? '', /\[exit 2\]/);
  });

  it('is not applicable to a documentation-only change', () => {
    const result = check(
      staticChecksGate,
      fixture(base, { 'docs/a.md': 'a\n' }),
      {},
      stub().runner,
    );
    assert.equal(result.status, 'not_applicable');
  });
});

describe('gate 8: quality ratchet (scripts/quality/ratchet.ts --changed)', () => {
  const base = {
    'package.json': '{ "name": "ratchet-fixture", "private": true, "type": "module" }\n',
    '.config/knip.json': JSON.stringify({
      entry: ['apps/api/src/index.ts'],
      project: ['apps/api/src/**/*.ts'],
    }),
    'apps/api/src/index.ts': 'const value = 1;\nconsole.log(value);\n',
  };

  it('fails on a new explicit any and passes a clean change', () => {
    const regressed = check(
      ratchetGate,
      fixture(base, { 'apps/api/src/index.ts': 'const value: any = 1;\nconsole.log(value);\n' }),
    );
    assert.equal(regressed.status, 'fail', regressed.output ?? '');
    assert.match(regressed.output ?? '', /regression/);
    const clean = check(
      ratchetGate,
      fixture(base, { 'apps/api/src/index.ts': 'const value = 2;\nconsole.log(value);\n' }),
    );
    assert.equal(clean.status, 'pass', clean.output ?? '');
  });
});

describe('gate 9: diff coverage', () => {
  const calc = `export function sign(value: number): string {
  if (value > 0) {
    return 'positive';
  }
  return 'other';
}
`;
  const base = {
    '.gitignore': 'node_modules\n',
    'packages/demo/package.json': '{ "name": "@fx/demo", "private": true, "type": "module" }\n',
    'packages/demo/src/calc.ts': calc,
    'packages/demo/test/calc.test.ts': `import { expect, it } from 'vitest';
import { sign } from '../src/calc.ts';
it('signs', () => {
  expect(sign(1)).toBe('positive');
  expect(sign(-1)).toBe('other');
});
`,
  };
  const helper = (body: string, testBody: string) => ({
    'packages/demo/src/calc.ts': `${calc}\n${body}`,
    'packages/demo/test/helper.test.ts': `import { expect, it } from 'vitest';\nimport * as calc from '../src/calc.ts';\nit('helper', () => {\n  ${testBody}\n});\n`,
  });

  it('fails on an uncovered changed line', () => {
    const root = fixture(
      base,
      helper(
        'export function double(value: number): number {\n  return value * 2;\n}\n',
        "expect(calc.sign(2)).toBe('positive');",
      ),
      linkVitest,
    );
    const result = check(diffCoverageGate, root);
    assert.equal(result.status, 'fail', result.output ?? '');
    assert.deepEqual(result.details?.uncovered, [
      { file: 'packages/demo/src/calc.ts', lines: [8, 9], branches: [] },
    ]);
  });

  it('fails on an uncovered branch of a covered line', () => {
    const root = fixture(
      base,
      helper(
        "export const parity = (value: number): string => (value % 2 === 0 ? 'even' : 'odd');\n",
        "expect(calc.parity(2)).toBe('even');",
      ),
      linkVitest,
    );
    const result = check(diffCoverageGate, root);
    assert.equal(result.status, 'fail', result.output ?? '');
    assert.deepEqual(result.details?.uncovered, [
      { file: 'packages/demo/src/calc.ts', lines: [], branches: [8] },
    ]);
  });

  it('passes when every changed line and branch runs', () => {
    const root = fixture(
      base,
      helper(
        "export const parity = (value: number): string => (value % 2 === 0 ? 'even' : 'odd');\n",
        "expect(calc.parity(2)).toBe('even');\n  expect(calc.parity(3)).toBe('odd');",
      ),
      linkVitest,
    );
    const result = check(diffCoverageGate, root);
    assert.equal(result.status, 'pass', result.output ?? '');
  });

  it('ignores a per-glob coverage threshold the diff does not decide, coloured output included', () => {
    const root = fixture(
      {
        ...base,
        'packages/demo/vitest.config.ts': `import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { coverage: { provider: 'v8', thresholds: { 'src/**': { functions: 100 } } } },
});
`,
      },
      helper(
        "export const parity = (value: number): string => (value % 2 === 0 ? 'even' : 'odd');\n" +
          'export function unused(): number {\n  return 1;\n}\n',
        "expect(calc.parity(2)).toBe('even');\n  expect(calc.parity(3)).toBe('odd');",
      ),
      linkVitest,
    );
    // The CI runners get a coloured summary; Vitest drops colour in agent sessions it detects.
    const colourVars = ['AI_AGENT', 'CLAUDECODE', 'NO_COLOR', 'FORCE_COLOR'] as const;
    const saved = colourVars.map((name) => [name, process.env[name]] as const);
    for (const name of colourVars) delete process.env[name];
    process.env.FORCE_COLOR = '1';
    let result: GateResult;
    try {
      result = check(diffCoverageGate, root);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    assert.equal(result.status, 'fail', result.output ?? '');
    assert.deepEqual(result.details?.uncovered, [
      { file: 'packages/demo/src/calc.ts', lines: [9, 10], branches: [] },
    ]);
  });

  it('still fails a failing test or an unhandled error that also trips a per-glob threshold', () => {
    const thresholdConfig = `import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { coverage: { provider: 'v8', reportOnFailure: true, thresholds: { 'src/**': { functions: 100 } } } },
});
`;
    for (const testBody of [
      "expect(calc.parity(2)).toBe('odd');",
      "expect(calc.parity(2)).toBe('even');\n  void Promise.reject(new Error('stray'));",
    ]) {
      const root = fixture(
        { ...base, 'packages/demo/vitest.config.ts': thresholdConfig },
        helper(
          "export const parity = (value: number): string => (value % 2 === 0 ? 'even' : 'odd');\n" +
            'export function unused(): number {\n  return 1;\n}\n',
          testBody,
        ),
        linkVitest,
      );
      const result = check(diffCoverageGate, root);
      assert.equal(result.status, 'fail', result.output ?? '');
      assert.match(String(JSON.stringify(result.details?.uncovered)), /vitest exited 1/, testBody);
    }
  });

  const vitestRuns = (result: GateResult) =>
    (result.command ?? '').split('\n').filter((line) => line.includes('vitest related')).length;

  it('runs again a Vitest run that ended unfinished with exit 0, and measures the second', () => {
    const root = fixture(
      {
        ...base,
        ...stallingSetup(
          "if (!existsSync('.stalled-once')) {\n    writeFileSync('.stalled-once', '');\n    await new Promise(() => {});\n  }",
        ),
      },
      helper(
        'export function double(value: number): number {\n  return value * 2;\n}\n',
        "expect(calc.sign(2)).toBe('positive');",
      ),
      linkVitest,
    );
    const result = check(diffCoverageGate, root);
    assert.equal(vitestRuns(result), 2, result.output ?? '');
    assert.deepEqual(result.details?.uncovered, [
      { file: 'packages/demo/src/calc.ts', lines: [8, 9], branches: [] },
    ]);
  });

  it('fails with the unfinished-run reason when the second run ends unfinished too', () => {
    const root = fixture(
      { ...base, ...stallingSetup('await new Promise(() => {});') },
      helper(
        'export function double(value: number): number {\n  return value * 2;\n}\n',
        'expect(calc.double(2)).toBe(4);',
      ),
      linkVitest,
    );
    const result = check(diffCoverageGate, root);
    assert.equal(result.status, 'fail', result.output ?? '');
    assert.equal(vitestRuns(result), 2, result.output ?? '');
    const [gap] = result.details?.uncovered as { reason?: string }[];
    assert.match(gap?.reason ?? '', /exited 0 twice without finishing its run/);
  });

  it('maps a Go cover profile onto the changed lines of the bridge', () => {
    const goBase = {
      'apps/bridge/go.mod': 'module example.com/bridge\n\ngo 1.22\n',
      'apps/bridge/calc/calc.go':
        'package calc\n\nfunc Sign(v int) string {\n\tif v > 0 {\n\t\treturn "positive"\n\t}\n\treturn "other"\n}\n',
      'apps/bridge/calc/calc_test.go':
        'package calc\n\nimport "testing"\n\nfunc TestSign(t *testing.T) {\n\tif Sign(1) != "positive" || Sign(-1) != "other" {\n\t\tt.Fatal("sign")\n\t}\n}\n',
    };
    const double = 'func Double(v int) int {\n\treturn v * 2\n}\n';
    const uncovered = fixture(goBase, {
      'apps/bridge/calc/calc.go': `${goBase['apps/bridge/calc/calc.go']}\n${double}`,
    });
    const failing = check(diffCoverageGate, uncovered);
    assert.equal(failing.status, 'fail', failing.output ?? '');
    assert.deepEqual(failing.details?.uncovered, [
      { file: 'apps/bridge/calc/calc.go', lines: [10, 11, 12], branches: [] },
    ]);
    const covered = fixture(goBase, {
      'apps/bridge/calc/calc.go': `${goBase['apps/bridge/calc/calc.go']}\n${double}`,
      'apps/bridge/calc/double_test.go':
        'package calc\n\nimport "testing"\n\nfunc TestDouble(t *testing.T) {\n\tif Double(2) != 4 {\n\t\tt.Fatal("double")\n\t}\n}\n',
    });
    assert.equal(check(diffCoverageGate, covered).status, 'pass');
  });
});

describe('gate 10: mutation (stubbed Stryker)', () => {
  const base = { 'packages/shared-config/src/x.ts': 'export const a = 1;\nexport const b = 2;\n' };
  const head = { 'packages/shared-config/src/x.ts': 'export const a = 1;\nexport const b = 3;\n' };

  function stryker(status: string): { runner: CommandRunner; calls: string[][] } {
    const calls: string[][] = [];
    const runner: CommandRunner = (argv, options) => {
      calls.push([...argv]);
      const report = {
        files: {
          'src/x.ts': {
            mutants: [
              { mutatorName: 'ArithmeticOperator', status, location: { start: { line: 2 } } },
            ],
          },
        },
      };
      writeFiles(options.cwd, { 'reports/mutation/mutation.json': JSON.stringify(report) });
      return { status: 0, output: 'stryker done' };
    };
    return { runner, calls };
  }

  it('fails on a surviving mutant and passes when every mutant is killed', () => {
    const survived = stryker('Survived');
    const failing = check(mutationGate, fixture(base, head), {}, survived.runner);
    assert.equal(failing.status, 'fail');
    assert.deepEqual(failing.details?.surviving, [
      'packages/shared-config/src/x.ts:2 ArithmeticOperator (Survived)',
    ]);
    assert.deepEqual(survived.calls[0]?.slice(1, 4), ['run', '--mutate', 'src/x.ts:2-2']);
    assert.equal(
      check(mutationGate, fixture(base, head), {}, stryker('Killed').runner).status,
      'pass',
    );
  });

  it('is not applicable outside shared-config and names #159', () => {
    const result = check(
      mutationGate,
      fixture({}, { 'packages/db/src/y.ts': 'export const y = 1;\n' }),
    );
    assert.equal(result.status, 'not_applicable');
    assert.match(String(result.details?.reason), /#159/);
  });
});

/** Puts gitleaks on PATH: the CI test job has it only in the runner's tool cache. */
function ensureGitleaks(): void {
  if (spawnSync('gitleaks', ['version'], { env: cleanEnv }).status === 0) return;
  const cache = process.env.RUNNER_TOOL_CACHE ?? '';
  const directory = existsSync(cache)
    ? readdirSync(cache).find((entry) => entry.startsWith('gitleaks-'))
    : undefined;
  assert.ok(directory, 'gitleaks is not installed (see .github/workflows/ci.yml for the version)');
  process.env.PATH = `${path.join(cache, directory)}${path.delimiter}${process.env.PATH}`;
}

describe('gate 11: secrets (gitleaks with the repository config)', () => {
  it('fails on a committed token and passes without one', () => {
    ensureGitleaks();
    const token = `ghp_${createHash('sha256')
      .update('verify-task fixture')
      .digest('base64')
      .replace(/[^0-9a-zA-Z]/g, '')
      .slice(0, 36)}`;
    const leaked = check(
      secretsGate,
      fixture({}, { 'src/settings.ts': `export const token = '${token}';\n` }),
    );
    assert.equal(leaked.status, 'fail', leaked.output ?? '');
    assert.doesNotMatch(leaked.output ?? '', new RegExp(token));
    const clean = check(
      secretsGate,
      fixture({}, { 'src/settings.ts': 'export const retries = 3;\n' }),
    );
    assert.equal(clean.status, 'pass', clean.output ?? '');
  });
});

describe('verifyTask', () => {
  it('records a gate that throws as failed and still runs the next gate', () => {
    const throwing: Gate = {
      id: 4,
      name: 'throws',
      run() {
        throw new Error('base tree install failed');
      },
    };
    const result = verifyTask({
      root: fixture({}, { 'src/a.ts': 'a' }),
      task: TASK,
      baseRef: 'base',
      headRef: 'HEAD',
      gates: [throwing, scopeGate],
    });
    assert.equal(result.passed, false);
    assert.deepEqual(
      result.gates.map((gate) => gate.status),
      ['fail', 'pass'],
    );
    assert.match(result.gates[0]?.output ?? '', /base tree install failed/);
  });
});

describe('verify-task.ts CLI', () => {
  function runCli(root: string, args: string[]) {
    // ensureGitleaks may have extended PATH after cleanEnv was taken. A set DATABASE_URL keeps the
    // CLI from provisioning real throwaway containers for these fixtures.
    const env = {
      ...cleanEnv,
      PATH: process.env.PATH,
      DATABASE_URL: 'postgres://unused@127.0.0.1:9/unused',
    };
    return spawnSync(TSX, [VERIFY_TASK, ...args], {
      cwd: root,
      encoding: 'utf8',
      env,
      timeout: 120_000,
    });
  }

  function tasksFile(task: Partial<TaskSpec>): string {
    const file = path.join(temporaryDirectory(), 'tasks.json');
    writeFileSync(file, JSON.stringify({ tasks: [{ ...TASK, ...task }] }));
    return file;
  }

  it('writes a result with all eleven gates that state.ts verify accepts', () => {
    ensureGitleaks();
    const root = fixture({}, { 'docs/note.md': '# note\n' });
    const out = path.join(temporaryDirectory(), 'result.json');
    const run = runCli(root, ['T99', '--base', 'base', '--out', out, '--tasks', tasksFile({})]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const result = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(result.passed, true);
    assert.deepEqual(
      result.gates.map((gate: GateResult) => gate.id),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    );
    assert.equal(result.head, git(root, ['rev-parse', 'HEAD']));
    const task = {
      id: 'T99',
      status: 'verifying',
      attempts: 0,
      evidence: { verify: null },
    } as unknown as Task;
    const state = { tasks: [task] } as unknown as StateFile;
    assert.equal(recordVerify(state, 'T99', result).tasks[0]?.status, 'in_review');
  });

  it('provisions a throwaway database when DATABASE_URL is unset', () => {
    ensureGitleaks();
    const root = fixture({}, { 'docs/note.md': '# note\n' });
    const out = path.join(temporaryDirectory(), 'result.json');
    const shims = path.join(temporaryDirectory(), 'bin');
    const log = path.join(temporaryDirectory(), 'commands.log');
    mkdirSync(shims, { recursive: true });
    const shim = (name: string, body: string) =>
      writeFileSync(
        path.join(shims, name),
        `#!/usr/bin/env bash\nprintf '${name}' >> "${log}"\nfor a in "$@"; do printf '|%s' "$a" >> "${log}"; done\nprintf '\\n' >> "${log}"\n${body}\n`,
        { mode: 0o755 },
      );
    shim('docker', 'case "$1" in start) exit 1 ;; port) echo 127.0.0.1:55432 ;; esac\nexit 0');
    shim('pnpm', 'exit 0');
    const { DATABASE_URL: _unset, ...rest } = cleanEnv;
    const env = { ...rest, PATH: `${shims}${path.delimiter}${process.env.PATH}` };
    const run = spawnSync(
      TSX,
      [VERIFY_TASK, 'T99', '--base', 'base', '--out', out, '--tasks', tasksFile({})],
      { cwd: root, encoding: 'utf8', env, timeout: 120_000 },
    );
    assert.ok(existsSync(out), run.stdout + run.stderr);
    assert.match(readFileSync(log, 'utf8'), /docker\|run\|.*pg-verify-/);
  });

  it('removes pairs of killed runs, names its own pair after its pid and removes it after the gates (D-016)', () => {
    ensureGitleaks();
    const root = fixture({}, { 'docs/note.md': '# note\n' });
    const shims = path.join(temporaryDirectory(), 'bin');
    const log = path.join(temporaryDirectory(), 'commands.log');
    mkdirSync(shims, { recursive: true });
    const shim = (name: string, body: string) =>
      writeFileSync(
        path.join(shims, name),
        `#!/usr/bin/env bash\nprintf '${name}' >> "${log}"\nfor a in "$@"; do printf '|%s' "$a" >> "${log}"; done\nprintf '\\n' >> "${log}"\n${body}\n`,
        { mode: 0o755 },
      );
    // pid 9999999 is above Linux's PID_MAX_LIMIT (4194304), so its pair belongs to a run that is gone.
    const orphans = ['pg-verify-9999999-0a1b2c-wt', 'rd-verify-9999999-0a1b2c-wt'];
    const live = `pg-verify-${process.pid}-0a1b2c-wt`;
    const listing = [...orphans, live, 'pg-prepush-wt'].join('\\n');
    shim(
      'docker',
      `case "$1" in start) exit 1 ;; port) echo 127.0.0.1:55432 ;; ps) [ "$2" = -a ] && printf '${listing}\\n' ;; esac\nexit 0`,
    );
    shim('pnpm', 'exit 0');
    const { DATABASE_URL: _unset, ...rest } = cleanEnv;
    const env = { ...rest, PATH: `${shims}${path.delimiter}${process.env.PATH}` };
    const out = path.join(temporaryDirectory(), 'result.json');
    spawnSync(TSX, [VERIFY_TASK, 'T99', '--base', 'base', '--out', out, '--tasks', tasksFile({})], {
      cwd: root,
      encoding: 'utf8',
      env,
      timeout: 120_000,
    });
    const commands = readFileSync(log, 'utf8').trim().split('\n');
    const pg = /^docker\|run\|-d\|--name\|(pg-verify-\d+-[0-9a-f]{6}-[^|]+)\|/m.exec(
      commands.join('\n'),
    )?.[1];
    assert.ok(pg, commands.join('\n'));
    const rd = pg.replace(/^pg-/, 'rd-');
    assert.equal(commands.at(-1), `docker|rm|-f|${pg}|${rd}`);
    const removals = commands.filter((command) => command.startsWith('docker|rm|-f|'));
    assert.equal(removals[0], `docker|rm|-f|${orphans.join('|')}`);
    assert.ok(
      !commands.some((command) => command.includes(live) && command.startsWith('docker|rm')),
    );
  });

  it('exits 1 when a gate fails and 2 on an unknown task or a dirty tree', () => {
    const root = fixture({}, { 'other/x.ts': 'export const x = 1;\n' });
    const out = path.join(temporaryDirectory(), 'result.json');
    const tasks = tasksFile({ allowed_paths: ['src/**'] });
    const failed = runCli(root, ['T99', '--base', 'base', '--out', out, '--tasks', tasks]);
    assert.equal(failed.status, 1, failed.stderr);
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).gates[0].status, 'fail');
    assert.equal(runCli(root, ['T00', '--base', 'base', '--tasks', tasks]).status, 2);
    writeFileSync(path.join(root, 'other/x.ts'), 'changed\n');
    const dirty = runCli(root, ['T99', '--base', 'base', '--tasks', tasks]);
    assert.equal(dirty.status, 2);
    assert.match(dirty.stderr, /uncommitted changes/);
  });
});
