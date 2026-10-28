import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  countAny,
  countLines,
  isMeasuredFile,
  parseComplexity,
  parseDuplication,
  parseKnip,
} from './quality/collect.ts';
import {
  anyRegression,
  complexityRegressions,
  duplicationRegressions,
  findRegressions,
  functionName,
  longFileRegressions,
  type Measurement,
  newCycles,
  newEntries,
} from './quality/compare.ts';

const SCRIPT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), 'quality/ratchet.ts');
const TSX = path.resolve(path.dirname(SCRIPT), '..', '..', 'node_modules', '.bin', 'tsx');
const directories: string[] = [];

after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function fixtureDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'quality-ratchet-'));
  directories.push(directory);
  return directory;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
}

function emptyMeasurement(overrides: Partial<Measurement> = {}): Measurement {
  return {
    cycles: [],
    unusedExports: [],
    unusedFiles: [],
    unusedDeps: [],
    complexity: [],
    duplication: { percent: 0, blocks: [] },
    longFiles: [],
    anyCount: 0,
    lineCounts: {},
    anyCounts: {},
    ...overrides,
  };
}

/** A function whose cognitive complexity grows with `extraBranches`. */
function complexFunction(name: string, extraBranches: number): string {
  const extra = Array.from(
    { length: extraBranches },
    (_, index) => `          if (i === ${index + 100}) total -= ${index};\n`,
  ).join('');
  return `export function ${name}(values: number[], flag: boolean): number {
  let total = 0;
  for (const value of values) {
    if (value > 0) {
      if (flag) {
        total += value;
      } else if (value > 10) {
        total -= value;
      } else {
        total += 1;
      }
    } else if (value < -5 && flag) {
      for (let i = 0; i < value; i++) {
        if (i % 2 === 0) {
          total += i;
${extra}        }
      }
    }
  }
  return total;
}
`;
}

/** Twelve lines that jscpd sees as one block of well over 50 tokens. */
const DUPLICATED_BLOCK = `export function describeRow(row: { id: number; name: string; score: number }): string {
  const parts: string[] = [];
  parts.push(\`id=\${row.id}\`);
  parts.push(\`name=\${row.name.trim().toLowerCase()}\`);
  if (row.score > 100) {
    parts.push('score=high');
  } else if (row.score > 50) {
    parts.push('score=medium');
  } else {
    parts.push('score=low');
  }
  return parts.join(';');
}
`;

function numberedLines(count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `export const line${index} = ${index};\n`,
  ).join('');
}

const BASE_FILES: Record<string, string> = {
  'package.json': '{ "name": "ratchet-fixture", "private": true, "type": "module" }\n',
  '.config/knip.json': JSON.stringify({
    entry: ['apps/api/src/index.ts'],
    project: ['apps/api/src/**/*.ts'],
    ignore: ['apps/api/src/long.ts'],
  }),
  'apps/api/src/index.ts': [
    "import { a } from './a.js';",
    "import { scoreBase } from './complex.js';",
    "import { describeRow } from './dup-one.js';",
    "import { other } from './dup-two.js';",
    "import { helper } from './util.js';",
    'console.log(a(), scoreBase([1], true), describeRow({ id: 1, name: "x", score: 1 }));',
    'console.log(other(), helper());',
    '',
  ].join('\n'),
  'apps/api/src/a.ts': "import { b } from './b.js';\n\nexport const a = () => b();\n",
  'apps/api/src/b.ts': 'export const b = () => 1;\n',
  'apps/api/src/complex.ts': complexFunction('scoreBase', 0),
  'apps/api/src/dup-one.ts': DUPLICATED_BLOCK,
  'apps/api/src/dup-two.ts': 'export function other(): number {\n  return 2;\n}\n',
  'apps/api/src/util.ts': 'export function helper(): number {\n  return 1;\n}\n',
  'apps/api/src/long.ts': numberedLines(390),
};

/** The base tree with one instance of every regression the ratchet must catch. */
const HEAD_FILES: Record<string, string> = {
  'apps/api/src/index.ts': `${BASE_FILES['apps/api/src/index.ts']}import { scoreNew } from './complex.js';\nconsole.log(scoreNew([2], false));\n`,
  'apps/api/src/b.ts':
    "import { a } from './a.js';\n\nexport const b = (): number => (a ? 1 : 0);\n",
  'apps/api/src/complex.ts': `${complexFunction('scoreBase', 3)}\n${complexFunction('scoreNew', 0)}`,
  'apps/api/src/dup-two.ts': `export function other(): number {\n  return 2;\n}\n\n${DUPLICATED_BLOCK.replace('describeRow', 'describeOther')}`,
  'apps/api/src/util.ts':
    'export function helper(value: any = 1): number {\n  return value;\n}\n\nexport const unusedThing = 2;\n',
  'apps/api/src/long.ts': numberedLines(420),
};

// Git exports GIT_DIR and friends to hook processes (pre-push runs this suite); fixture commands
// that inherit them would write into the repository being pushed.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv });
}

function runRatchet(cwd: string, args: string[]) {
  return spawnSync(TSX, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env: cleanEnv,
    timeout: 180_000,
  });
}

describe('ratchet.ts --changed on a fixture repository', () => {
  let root = '';
  let clean: ReturnType<typeof runRatchet>;
  let regressed: ReturnType<typeof runRatchet>;

  before(() => {
    root = fixtureDirectory();
    git(root, ['init', '-q', '-b', 'base']);
    git(root, ['config', 'user.email', 'fixture@quality.test']);
    git(root, ['config', 'user.name', 'fixture']);
    writeFiles(root, BASE_FILES);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'base']);
    clean = runRatchet(root, ['--changed', 'HEAD']);
    writeFiles(root, HEAD_FILES);
    regressed = runRatchet(root, ['--changed', 'HEAD']);
  });

  it('passes when nothing changed', () => {
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.match(clean.stdout, /no regression/);
  });

  it('fails with exit 1 when the working tree regresses', () => {
    assert.equal(regressed.status, 1, regressed.stdout + regressed.stderr);
  });

  it('detects a new import cycle', () => {
    assert.match(regressed.stdout, /\[cycle\] apps\/api\/src\/a\.ts <-> apps\/api\/src\/b\.ts/);
  });

  it('detects a new unused export', () => {
    assert.match(regressed.stdout, /\[unused-export\] apps\/api\/src\/util\.ts:unusedThing/);
  });

  it('detects a new function above complexity 15', () => {
    assert.match(
      regressed.stdout,
      /\[complexity\] new function above 15: apps\/api\/src\/complex\.ts::export function scoreNew/,
    );
  });

  it('detects a touched function whose complexity rose', () => {
    assert.match(
      regressed.stdout,
      /\[complexity\] complexity rose: apps\/api\/src\/complex\.ts::export function scoreBase.*\((\d+) -> (\d+)\)/,
    );
  });

  it('detects a new duplicated block', () => {
    assert.match(
      regressed.stdout,
      /\[duplication\] apps\/api\/src\/dup-one\.ts and apps\/api\/src\/dup-two\.ts share a new \d+-line block/,
    );
  });

  it('detects a file grown past 400 lines', () => {
    assert.match(
      regressed.stdout,
      /\[long-file\] apps\/api\/src\/long\.ts grew past 400 lines \(390 -> 420\)/,
    );
  });

  it('detects a new explicit any', () => {
    assert.match(
      regressed.stdout,
      /\[any\] `any` in changed files rose \(0 -> 1\): apps\/api\/src\/util\.ts/,
    );
  });
});

describe('comparisons', () => {
  const changed = new Set(['a.ts', 'b.ts']);

  it('treats a cycle that gained a member as new and ignores member order', () => {
    const base = [['a.ts', 'b.ts']];
    assert.deepEqual(newCycles(base, [['b.ts', 'a.ts']]), []);
    assert.deepEqual(newCycles(base, [['a.ts', 'b.ts', 'c.ts']]), [['a.ts', 'b.ts', 'c.ts']]);
  });

  it('reports only entries that were not there before', () => {
    assert.deepEqual(newEntries(['x', 'y'], ['y', 'z']), ['z']);
  });

  it('flags new and risen functions in changed files only', () => {
    const base = [{ key: 'a.ts::f', file: 'a.ts', score: 20 }];
    const head = [
      { key: 'a.ts::f', file: 'a.ts', score: 20 },
      { key: 'b.ts::g', file: 'b.ts', score: 16 },
      { key: 'c.ts::h', file: 'c.ts', score: 30 },
    ];
    assert.deepEqual(complexityRegressions(base, head, changed), [
      'new function above 15: b.ts::g (16)',
    ]);
    const risen = [{ key: 'a.ts::f', file: 'a.ts', score: 21 }];
    assert.deepEqual(complexityRegressions(base, risen, changed), [
      'complexity rose: a.ts::f (20 -> 21)',
    ]);
    const lowered = [{ key: 'a.ts::f', file: 'a.ts', score: 18 }];
    assert.deepEqual(complexityRegressions(base, lowered, changed), []);
  });

  it('reads the declared name of a complexity key line', () => {
    const cases: Array<[string, string | undefined]> = [
      ['function f(a) {', 'f'],
      ['async function f(a) {', 'f'],
      ['export function f(a) {', 'f'],
      ['export default async function f(a) {', 'f'],
      ['const f = (a) => {', 'f'],
      ['const f = async (a) => {', 'f'],
      ['export const f = (a) => {', 'f'],
      ['f(a) {', 'f'],
      ['async f(a) {', 'f'],
      ['private async handleMessage(a) {', 'handleMessage'],
      ['protected static run(a) {', 'run'],
      ['f<T>(a: T) {', 'f'],
      ['function f(a) {#2', 'f'],
      ['async (req, reply) => {', undefined],
      ['function (a) {', undefined],
      ['if (a) {', undefined],
      ['{items.map((e) => (', undefined],
    ];
    for (const [line, name] of cases) assert.equal(functionName(`a.ts::${line}`), name, line);
  });

  it('keeps a renamed function new and ignores a name repeated in head', () => {
    const base = [{ key: 'a.ts::function run(x) {', file: 'a.ts', score: 40 }];
    assert.deepEqual(
      complexityRegressions(
        base,
        [{ key: 'a.ts::function execute(x) {', file: 'a.ts', score: 40 }],
        changed,
      ),
      ['new function above 15: a.ts::function execute(x) { (40)'],
    );
    const repeated = [
      { key: 'a.ts::run(x: number) {', file: 'a.ts', score: 40 },
      { key: 'a.ts::run(y: string) {', file: 'a.ts', score: 30 },
    ];
    assert.deepEqual(complexityRegressions(base, repeated, changed), [
      'new function above 15: a.ts::run(x: number) { (40)',
      'new function above 15: a.ts::run(y: string) { (30)',
    ]);
  });

  it('matches a named function whose signature line changed to its base score', () => {
    const base = [
      {
        key: 'a.ts::async function teardown(ctx: Ctx, id: string): Promise<R> {',
        file: 'a.ts',
        score: 60,
      },
      { key: 'a.ts::async (req, reply) => {', file: 'a.ts', score: 20 },
    ];
    const edited = [
      { key: 'a.ts::async function teardown(', file: 'a.ts', score: 60 },
      { key: 'a.ts::async (req, reply) => {#2', file: 'a.ts', score: 18 },
    ];
    assert.deepEqual(complexityRegressions(base, edited, changed), [
      'new function above 15: a.ts::async (req, reply) => {#2 (18)',
    ]);
    const risen = [{ key: 'a.ts::async function teardown(', file: 'a.ts', score: 61 }];
    assert.deepEqual(complexityRegressions(base, risen, changed), [
      'complexity rose: a.ts::async function teardown( (60 -> 61)',
    ]);
    const twice = [
      { key: 'a.ts::function g(x: number) {', file: 'a.ts', score: 20 },
      { key: 'a.ts::function g(y: string) {', file: 'a.ts', score: 20 },
    ];
    assert.deepEqual(
      complexityRegressions(
        twice,
        [{ key: 'a.ts::function g(', file: 'a.ts', score: 20 }],
        changed,
      ),
      ['new function above 15: a.ts::function g( (20)'],
    );
  });

  it('ignores duplicated blocks that existed at base or touch no changed file', () => {
    const old = { key: 'a.ts | c.ts | 1', files: ['a.ts', 'c.ts'] as [string, string], lines: 12 };
    const fresh = {
      key: 'b.ts | c.ts | 2',
      files: ['b.ts', 'c.ts'] as [string, string],
      lines: 11,
    };
    const elsewhere = {
      key: 'c.ts | d.ts | 3',
      files: ['c.ts', 'd.ts'] as [string, string],
      lines: 10,
    };
    assert.deepEqual(duplicationRegressions([old], [old, fresh, elsewhere], changed), [fresh]);
  });

  it('flags a changed file that crossed the limit or grew above it, not one at the limit', () => {
    assert.deepEqual(longFileRegressions({ 'a.ts': 400 }, { 'a.ts': 400 }, changed), []);
    assert.deepEqual(longFileRegressions({ 'a.ts': 400 }, { 'a.ts': 401 }, changed), [
      'a.ts grew past 400 lines (400 -> 401)',
    ]);
    assert.deepEqual(longFileRegressions({ 'a.ts': 500 }, { 'a.ts': 499 }, changed), []);
    assert.deepEqual(longFileRegressions({ 'a.ts': 500 }, { 'a.ts': 501 }, changed), [
      'a.ts is above 400 lines and grew (500 -> 501)',
    ]);
    assert.deepEqual(longFileRegressions({}, { 'b.ts': 450 }, changed), [
      'b.ts grew past 400 lines (0 -> 450)',
    ]);
    assert.deepEqual(longFileRegressions({}, { 'c.ts': 900 }, changed), []);
  });

  it('compares the any count of the changed files only', () => {
    assert.equal(anyRegression({ 'a.ts': 2 }, { 'a.ts': 1, 'b.ts': 1 }, changed), undefined);
    assert.equal(
      anyRegression({ 'a.ts': 1 }, { 'a.ts': 1, 'b.ts': 1, 'c.ts': 9 }, changed),
      '`any` in changed files rose (1 -> 2): b.ts',
    );
  });

  it('finds nothing when both measurements are equal', () => {
    const same = emptyMeasurement({ cycles: [['a.ts', 'b.ts']], unusedExports: ['a.ts:x'] });
    assert.deepEqual(findRegressions(same, same, changed), []);
  });
});

describe('collectors', () => {
  it('measures only non-test, non-generated sources of the scope', () => {
    assert.equal(isMeasuredFile('apps/api/src/server.ts'), true);
    assert.equal(isMeasuredFile('packages/db/src/schema/players.ts'), true);
    assert.equal(isMeasuredFile('apps/web/src/app/page.tsx'), true);
    assert.equal(isMeasuredFile('apps/api/src/lib/x.test.ts'), false);
    assert.equal(isMeasuredFile('apps/api/test/helpers/seed.ts'), false);
    assert.equal(isMeasuredFile('packages/db/drizzle/0001_init.sql'), false);
    assert.equal(isMeasuredFile('apps/web/src/lib/asset-manifest.ts'), false);
    assert.equal(isMeasuredFile('apps/bridge/main.go'), false);
    assert.equal(isMeasuredFile('scripts/heavy-slot.ts'), false);
    assert.equal(isMeasuredFile('apps/api/vitest.config.ts'), false);
  });

  it('counts explicit any but not words or comments containing it', () => {
    const text = [
      'const a: any = 1;',
      'const b = c as any;',
      'const d: Record<string, any> = {};',
      'const e: Array<any> = [];',
      'type F = () => any;',
      '// a: any in a comment',
      '/* b: any */',
      'const company = "many anyone";',
      'const anything: anyLike = 1;',
    ].join('\n');
    assert.equal(countAny(text), 5);
  });

  it('counts lines without the trailing newline', () => {
    assert.equal(countLines(''), 0);
    assert.equal(countLines('a\nb\n'), 2);
    assert.equal(countLines('a\nb'), 2);
  });

  it('keys complexity by source line text so moved functions keep their key', () => {
    const output = [
      '::notice title=lint/complexity/noExcessiveCognitiveComplexity,file=apps/api/src/a.ts,line=3,endLine=3,col=10,endColumn=11::Excessive complexity of 18 detected (max: 15).',
      '::notice title=lint/complexity/noExcessiveCognitiveComplexity,file=apps/api/src/a.ts,line=9,endLine=9,col=10,endColumn=11::Excessive complexity of 16 detected (max: 15).',
      '::notice title=lint/complexity/noExcessiveCognitiveComplexity,file=apps/api/src/a.test.ts,line=1,endLine=1,col=1,endColumn=2::Excessive complexity of 40 detected (max: 15).',
    ].join('\n');
    const lines = ['', '', '  handler(req) {', '', '', '', '', '', '  handler(req) {'];
    assert.deepEqual(
      parseComplexity(output, '/repo', () => lines),
      [
        { key: 'apps/api/src/a.ts::handler(req) {', file: 'apps/api/src/a.ts', score: 18 },
        { key: 'apps/api/src/a.ts::handler(req) {#2', file: 'apps/api/src/a.ts', score: 16 },
      ],
    );
  });

  it('keys duplicated blocks by files and text, not by line numbers', () => {
    const report = (start: number) => ({
      statistics: { total: { percentage: 1.234 } },
      duplicates: [
        {
          lines: 12,
          fragment: start === 1 ? '  const x = 1;\n  return x;' : '  const x = 1;\n    return   x;',
          firstFile: { name: '/repo/apps/api/src/b.ts', start },
          secondFile: { name: '/repo/apps/api/src/a.ts', start: start + 5 },
        },
      ],
    });
    const first = parseDuplication(report(1), '/repo');
    const moved = parseDuplication(report(40), '/repo');
    assert.equal(first.percent, 1.23);
    assert.deepEqual(first.blocks[0]?.files, ['apps/api/src/a.ts', 'apps/api/src/b.ts']);
    assert.equal(first.blocks[0]?.key, moved.blocks[0]?.key);
  });

  it('keeps each knip cycle once, as its sorted members', () => {
    const member = (name: string) => ({ name });
    const parsed = parseKnip({
      issues: [
        {
          file: 'apps/api/src/b.ts',
          cycles: [[member('apps/api/src/b.ts'), member('apps/api/src/a.ts')]],
        },
        {
          file: 'apps/api/src/a.ts',
          cycles: [[member('apps/api/src/a.ts'), member('apps/api/src/b.ts')]],
        },
      ],
    });
    assert.deepEqual(parsed.cycles, [['apps/api/src/a.ts', 'apps/api/src/b.ts']]);
  });

  it('reads unused exports, files and dependencies of the scope from knip', () => {
    const parsed = parseKnip({
      issues: [
        { file: 'apps/api/src/orphan.ts', files: [{ name: 'apps/api/src/orphan.ts' }] },
        { file: 'apps/api/test/orphan.ts', files: [{ name: 'apps/api/test/orphan.ts' }] },
        { file: 'apps/api/src/util.ts', exports: [{ name: 'x' }], types: [{ name: 'T' }] },
        { file: 'apps/api/test/helper.ts', exports: [{ name: 'y' }] },
        { file: 'apps/api/package.json', dependencies: [{ name: 'left-pad' }] },
        { file: 'package.json', devDependencies: [{ name: 'root-only' }] },
        {
          file: 'infrastructure/docker/rnsquadjs/plugins/x/package.json',
          dependencies: [{ name: 'z' }],
        },
      ],
    });
    assert.deepEqual(parsed, {
      cycles: [],
      unusedExports: ['apps/api/src/util.ts:T', 'apps/api/src/util.ts:x'],
      unusedFiles: ['apps/api/src/orphan.ts'],
      unusedDeps: ['apps/api/package.json:left-pad'],
    });
  });
});
