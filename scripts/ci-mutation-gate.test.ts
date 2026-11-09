import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { parse } from 'yaml';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const workflow = readFileSync(path.join(REPOSITORY_ROOT, '.github/workflows/ci.yml'), 'utf8');
const temporaryRoots: string[] = [];

after(() => {
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
});

/** The `run: |` body of the mutation job's gate step, dedented as the runner hands it to bash. */
function gateScript(): string {
  const start = workflow.indexOf('      - name: Decide whether shared-config changed\n');
  assert.ok(start >= 0, 'the mutation gate step is missing');
  const lines = workflow.slice(start).split('\n');
  const runLine = lines.indexOf('        run: |');
  assert.ok(runLine >= 0, 'the gate step has no run block');
  const body: string[] = [];
  for (const line of lines.slice(runLine + 1)) {
    if (line !== '' && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}

/**
 * The environment of the test without the `GIT_*` variables. A git hook (the pre-push checklist
 * runs this suite) exports `GIT_DIR` and friends; inherited, they point every `git` call below at the
 * repository being pushed instead of the scratch one, so `init` set `core.bare`, `config` replaced
 * the user name and `commit` stacked scratch commits on the pushed branch.
 */
function scratchGitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  );
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: scratchGitEnv() });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/**
 * A repository with three master commits: `initial`, `sharedConfig` (touches
 * packages/shared-config) and `docs` (touches neither), as a push of `docs`
 * after a cancelled push of `sharedConfig` would see them.
 */
function createHistory() {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-mutation-gate-'));
  temporaryRoots.push(root);
  const repo = path.join(root, 'repo');
  mkdirSync(path.join(repo, 'packages/shared-config'), { recursive: true });
  git(repo, 'init', '--quiet', '--initial-branch=master');
  git(repo, 'config', 'user.email', 'ci@example.invalid');
  git(repo, 'config', 'user.name', 'ci');
  writeFileSync(path.join(repo, 'packages/shared-config/index.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(repo, 'README.md'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '--quiet', '-m', 'initial');
  const initial = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(repo, 'packages/shared-config/index.ts'), 'export const a = 2;\n');
  git(repo, 'commit', '--quiet', '-am', 'shared-config');
  const sharedConfig = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(repo, 'README.md'), 'two\n');
  git(repo, 'commit', '--quiet', '-am', 'docs');
  const docs = git(repo, 'rev-parse', 'HEAD');
  return { root, repo, initial, sharedConfig, docs };
}

/**
 * Runs the gate for a push of `sha` whose `github.event.before` is `before`,
 * with `lastGreenSha` as the head of the newest successful ci run on master
 * (empty: there is none). Returns the `run=` output.
 */
function runGate(options: {
  repo: string;
  root: string;
  sha: string;
  before: string;
  lastGreenSha: string;
  eventName?: string;
}): string {
  const bin = path.join(options.root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, 'gh'),
    `#!/usr/bin/env bash\nprintf '%s' "${options.lastGreenSha}"\n`,
    { mode: 0o755 },
  );
  const output = path.join(options.root, 'github-output');
  writeFileSync(output, '');
  const result = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', '-c', gateScript()],
    {
      cwd: options.repo,
      encoding: 'utf8',
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        GITHUB_OUTPUT: output,
        GITHUB_EVENT_NAME: options.eventName ?? 'push',
        GITHUB_SHA: options.sha,
        BEFORE: options.before,
        GH_TOKEN: 'unused',
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const match = /^run=(\w+)$/mu.exec(readFileSync(output, 'utf8'));
  assert.ok(match, 'the gate wrote no run= output');
  return match[1] as string;
}

describe('ci mutation gate', () => {
  it('builds its scratch history without touching the repository a git hook points at', () => {
    const sentinel = mkdtempSync(path.join(tmpdir(), 'gate-sentinel-'));
    git(sentinel, 'init', '--quiet', '--initial-branch=master');
    const configBefore = readFileSync(path.join(sentinel, '.git/config'), 'utf8');
    const previous = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(sentinel, '.git');
    try {
      createHistory();
    } finally {
      if (previous === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previous;
    }
    assert.equal(readFileSync(path.join(sentinel, '.git/config'), 'utf8'), configBefore);
    const log = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
      cwd: sentinel,
      encoding: 'utf8',
      env: scratchGitEnv(),
    });
    assert.notEqual(log.status, 0, 'a scratch commit landed in the hooked repository');
  });

  it('runs for a push after a cancelled run that changed shared-config', () => {
    const history = createHistory();
    // The shared-config push (run N) was cancelled by the docs push (run N+1), whose
    // github.event.before is the cancelled commit: only the last green run proves the
    // shared-config change was ever mutation-tested.
    const run = runGate({
      ...history,
      sha: history.docs,
      before: history.sharedConfig,
      lastGreenSha: history.initial,
    });
    assert.equal(run, 'true');
  });

  it('skips when shared-config is unchanged since the last green run', () => {
    const history = createHistory();
    const run = runGate({
      ...history,
      sha: history.docs,
      before: history.sharedConfig,
      lastGreenSha: history.sharedConfig,
    });
    assert.equal(run, 'false');
  });

  it('runs when there is no green run to compare with', () => {
    const history = createHistory();
    const run = runGate({
      ...history,
      sha: history.docs,
      before: history.sharedConfig,
      lastGreenSha: '',
    });
    assert.equal(run, 'true');
  });

  it('runs for a manual dispatch', () => {
    const history = createHistory();
    const run = runGate({
      ...history,
      sha: history.docs,
      before: history.sharedConfig,
      lastGreenSha: history.sharedConfig,
      eventName: 'workflow_dispatch',
    });
    assert.equal(run, 'true');
  });
});

describe('ci job order', () => {
  const jobs = (parse(workflow) as { jobs: Record<string, { needs?: string | string[] }> }).jobs;

  // At the start only `checks` and `test` hold the two squad-ci runners, so `test`, the longest
  // job, never queues behind the shorter ones (#320); a red `checks` also spends no runner on them.
  for (const job of ['mutation', 'web-e2e-mocked', 'test-scripts']) {
    it(`starts ${job} only after checks`, () => {
      assert.deepEqual([jobs[job]?.needs].flat(), ['checks']);
    });
  }

  it('keeps the operations-script contracts out of the test job', () => {
    const { jobs: parsed } = parse(workflow) as {
      jobs: Record<string, { steps: Array<{ run?: string }> }>;
    };
    const commands = (job: string) => parsed[job]?.steps.map((step) => step.run);
    assert.ok(commands('test-scripts')?.includes('pnpm test:scripts'));
    assert.ok(commands('test')?.includes('pnpm test:cov'));
    assert.ok(!commands('test')?.includes('pnpm test:scripts'));
  });

  it('lets checks and test start together', () => {
    for (const job of ['checks', 'test']) {
      assert.ok(jobs[job], `the ${job} job is missing`);
      assert.equal(jobs[job].needs, undefined, job);
    }
  });
});
