import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { parse } from 'yaml';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const SCRIPT = path.join(REPOSITORY_ROOT, 'scripts/ci-pressure-snapshot.sh');
const SLICE = '/actions.slice/actions-runners.slice';
const RUNNER = `${SLICE}/actions-runner-stand-ci-1.service`;
const roots: string[] = [];

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

interface Counters {
  high: number;
  nrThrottled: number;
  throttledUsec: number;
  memoryFullUs: number;
  hostCpuSomeUs: number;
}

const psi = (some: number, full: number) =>
  `some avg10=0.00 avg60=0.00 avg300=0.00 total=${some}\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=${full}\n`;

/** A fake /sys/fs/cgroup and /proc whose own cgroup is `ownCgroup`. */
function fakeHost(ownCgroup: string) {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-pressure-'));
  roots.push(root);
  const cgroupRoot = path.join(root, 'cgroup');
  const procRoot = path.join(root, 'proc');
  mkdirSync(path.join(procRoot, 'self'), { recursive: true });
  mkdirSync(path.join(procRoot, 'pressure'));
  writeFileSync(path.join(procRoot, 'self/cgroup'), `0::${ownCgroup}\n`);
  const write = (cgroup: string, counters: Counters) => {
    const dir = path.join(cgroupRoot, cgroup);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'memory.events'),
      `low 0\nhigh ${counters.high}\nmax 0\noom 0\noom_kill 0\n`,
    );
    writeFileSync(
      path.join(dir, 'cpu.stat'),
      `usage_usec 100\nnr_periods 50\nnr_throttled ${counters.nrThrottled}\nthrottled_usec ${counters.throttledUsec}\n`,
    );
    writeFileSync(path.join(dir, 'memory.pressure'), psi(10, counters.memoryFullUs));
    writeFileSync(path.join(dir, 'cpu.pressure'), psi(20, 0));
    writeFileSync(path.join(dir, 'io.pressure'), psi(30, 5));
    writeFileSync(path.join(procRoot, 'pressure/cpu'), psi(counters.hostCpuSomeUs, 0));
    writeFileSync(path.join(procRoot, 'pressure/memory'), psi(1, 1));
    writeFileSync(path.join(procRoot, 'pressure/io'), psi(2, 2));
  };
  const run = (...args: string[]) =>
    spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CI_PRESSURE_CGROUP_ROOT: cgroupRoot,
        CI_PRESSURE_PROC_ROOT: procRoot,
      },
    });
  return { root, write, run };
}

const counters = (overrides: Partial<Counters> = {}): Counters => ({
  high: 100,
  nrThrottled: 7,
  throttledUsec: 1_000_000,
  memoryFullUs: 2_000_000,
  hostCpuSomeUs: 3_000_000,
  ...overrides,
});

describe('ci-pressure-snapshot.sh', () => {
  it('reads the runner slice above its own service cgroup', () => {
    const host = fakeHost(RUNNER);
    host.write(SLICE, counters());
    const file = path.join(host.root, 'snapshot');

    const result = host.run('snapshot', file);

    assert.equal(result.status, 0, result.stderr);
    const lines = readFileSync(file, 'utf8').split('\n');
    assert.ok(lines.includes(`cgroup=${SLICE}`));
    assert.ok(lines.includes('cgroup.memory.events.high=100'));
    assert.ok(lines.includes('cgroup.cpu.stat.nr_throttled=7'));
    assert.ok(lines.includes('cgroup.cpu.stat.throttled_usec=1000000'));
    assert.ok(lines.includes('cgroup.memory.pressure.full_total_us=2000000'));
    assert.ok(lines.includes('cgroup.io.pressure.some_total_us=30'));
    assert.ok(lines.includes('host.cpu.pressure.some_total_us=3000000'));
    assert.ok(lines.some((line) => /^time_ms=\d+$/.test(line)));
  });

  it('prints the delta of every counter between two snapshots', () => {
    const host = fakeHost(RUNNER);
    const before = path.join(host.root, 'before');
    const afterFile = path.join(host.root, 'after');
    host.write(SLICE, counters());
    host.run('snapshot', before);
    host.write(
      SLICE,
      counters({ high: 160, nrThrottled: 9, memoryFullUs: 4_500_000, hostCpuSomeUs: 3_000_500 }),
    );
    host.run('snapshot', afterFile);

    const result = host.run('report', before, afterFile);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`pressure report for cgroup ${SLICE} over`));
    assert.match(result.stdout, /cgroup\.memory\.events\.high\s+100\s+160\s+60\n/);
    assert.match(result.stdout, /cgroup\.cpu\.stat\.nr_throttled\s+7\s+9\s+2\n/);
    assert.match(
      result.stdout,
      /cgroup\.memory\.pressure\.full_total_us\s+2000000\s+4500000\s+2500000 {2}\(2\.5 s,/,
    );
    assert.match(result.stdout, /host\.cpu\.pressure\.some_total_us\s+3000000\s+3000500\s+500/);
  });

  it('falls back to its own cgroup outside a runner slice', () => {
    const own = '/user.slice/session-1.scope';
    const host = fakeHost(own);
    host.write(own, counters({ high: 5 }));
    const file = path.join(host.root, 'snapshot');

    host.run('snapshot', file);

    const lines = readFileSync(file, 'utf8').split('\n');
    assert.ok(lines.includes(`cgroup=${own}`));
    assert.ok(lines.includes('cgroup.memory.events.high=5'));
  });

  it('never fails: missing counters, a missing snapshot and bad arguments exit 0', () => {
    const host = fakeHost(RUNNER);
    const file = path.join(host.root, 'snapshot');

    const snapshot = host.run('snapshot', file);
    assert.equal(snapshot.status, 0);
    assert.deepEqual(
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('cgroup.')),
      [],
    );

    const report = host.run('report', path.join(host.root, 'absent'), file);
    assert.equal(report.status, 0);
    assert.match(report.stdout, /no snapshot to compare/);

    assert.equal(host.run().status, 0);
    assert.equal(host.run('snapshot').status, 0);
    assert.equal(host.run('snapshot', path.join(host.root, 'no-such-dir/file')).status, 0);
  });
});

describe('ci.yml test job', () => {
  const steps = (
    parse(readFileSync(path.join(REPOSITORY_ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
      jobs: { test: { steps: Array<{ name?: string; run?: string; if?: string }> } };
    }
  ).jobs.test.steps;
  const index = (predicate: (step: (typeof steps)[number]) => boolean) => {
    const found = steps.findIndex(predicate);
    assert.notEqual(found, -1);
    return found;
  };

  it('snapshots the pressure right before the suites and reports it after them, even on failure', () => {
    const suites = index((step) => step.run === 'pnpm test:cov');
    const before = index((step) =>
      /ci-pressure-snapshot\.sh snapshot .*before/.test(step.run ?? ''),
    );
    const report = index((step) => /ci-pressure-snapshot\.sh report/.test(step.run ?? ''));

    assert.equal(before, suites - 1);
    assert.equal(report, suites + 1);
    assert.equal(steps[report]?.if, 'always()');
  });

  it('cannot fail the job from a diagnostic command', () => {
    const diagnostic = steps.filter((step) => step.run?.includes('ci-pressure-snapshot.sh'));
    assert.equal(diagnostic.length, 2);
    for (const step of diagnostic) {
      for (const line of (step.run ?? '').trim().split('\n')) {
        assert.match(line, /\|\| true$/, line);
      }
    }
  });
});
