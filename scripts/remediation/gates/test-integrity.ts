/**
 * Gate 3 (plan.md 3.5): the change keeps every existing test working as a test.
 *
 * Fails on: a deleted (or renamed, which `--no-renames` reports as deleted) pre-existing test
 * file; more skip/only/todo markers in a test file than at base; fewer assertions in a
 * pre-existing test file than at base; fewer test cases in total than at base. Deletions and
 * lower counts inside the task's `protected_exceptions` are allowed (an R1 removal task lists the
 * tests of the code it removes there) and are reported in `details.excepted`; new skip markers
 * never are. Counting is textual, over the two revisions of each changed test file, so unchanged
 * files cannot change the totals.
 */
import { fileAt, type Gate, type GateContext, isTestFile, matchesAnyGlob } from './context.ts';

const SKIP_MARKERS = [
  /\b(?:it|test|describe|suite|bench)\.(?:skip|only|todo|skipIf|runIf)\b/g,
  /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/g,
  /\bt\.(?:skip|todo)\s*\(/g,
  /[{,]\s*(?:skip|only|todo)\s*:\s*(?:true\b|['"`])/g,
  /\bt\.Skip(?:Now|f)?\s*\(/g,
];
const ASSERTIONS = [
  /\bexpect(?:\.soft)?\s*\(/g,
  /\bassert(?:\.\w+)*\s*\(/g,
  /\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(/g,
  /\brequire\.\w+\s*\(/g,
];
const TEST_CASES = [/(?<![.\w$])(?:it|test)(?:\.\w+)*\s*\(/g, /^func Test\w*\s*\(/gm];

function count(text: string | undefined, patterns: readonly RegExp[]): number {
  if (text === undefined) return 0;
  return patterns.reduce((total, pattern) => total + (text.match(pattern)?.length ?? 0), 0);
}

interface FileCounts {
  file: string;
  excepted: boolean;
  existedAtBase: boolean;
  deleted: boolean;
  skips: [number, number];
  assertions: [number, number];
  tests: [number, number];
}

function measure(context: GateContext, file: string): FileCounts {
  const before = fileAt(context.root, context.base, file);
  const after = fileAt(context.root, context.head, file);
  return {
    file,
    excepted: matchesAnyGlob(file, context.task.protected_exceptions),
    existedAtBase: before !== undefined,
    deleted: before !== undefined && after === undefined,
    skips: [count(before, SKIP_MARKERS), count(after, SKIP_MARKERS)],
    assertions: [count(before, ASSERTIONS), count(after, ASSERTIONS)],
    tests: [count(before, TEST_CASES), count(after, TEST_CASES)],
  };
}

function lowered(entry: FileCounts): boolean {
  return entry.existedAtBase && !entry.deleted && entry.assertions[1] < entry.assertions[0];
}

export const testIntegrityGate: Gate = {
  id: 3,
  name: 'test integrity',
  run(context) {
    const counts = context.changes
      .map((change) => change.path)
      .filter(isTestFile)
      .map((file) => measure(context, file));
    const deleted = counts.filter((entry) => entry.deleted);
    const fewerAssertions = counts.filter(lowered);
    const newSkips = counts.filter((entry) => entry.skips[1] > entry.skips[0]);
    const counted = counts.filter((entry) => !entry.excepted);
    const testCount: [number, number] = [
      counted.reduce((total, entry) => total + entry.tests[0], 0),
      counted.reduce((total, entry) => total + entry.tests[1], 0),
    ];
    const violations = [
      ...deleted.filter((entry) => !entry.excepted).map((entry) => `deleted test ${entry.file}`),
      ...fewerAssertions
        .filter((entry) => !entry.excepted)
        .map(
          (entry) =>
            `${entry.file}: ${entry.assertions[1]} assertions, ${entry.assertions[0]} at base`,
        ),
      ...newSkips.map(
        (entry) =>
          `${entry.file}: ${entry.skips[1]} skip/only/todo markers, ${entry.skips[0]} at base`,
      ),
    ];
    if (testCount[1] < testCount[0]) {
      violations.push(
        `changed test files hold ${testCount[1]} test cases, ${testCount[0]} at base`,
      );
    }
    const excepted = [...deleted, ...fewerAssertions].filter((entry) => entry.excepted);
    return {
      id: this.id,
      name: this.name,
      status: violations.length === 0 ? 'pass' : 'fail',
      details: {
        violations,
        excepted: excepted.map((entry) => entry.file),
        testCases: { base: testCount[0], head: testCount[1] },
      },
    };
  },
};
