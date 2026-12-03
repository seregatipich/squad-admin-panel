/**
 * scripts/pre-push-checklist.sh with shims for pnpm and gitleaks, in a fixture repository with a
 * bare `origin`: which pushes it gates, which steps a diff selects and that a failing step blocks
 * the push. The merge-base measurement and the real gitleaks scan are covered with real tools by
 * scripts/test-pre-push-checklist.sh.
 */
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  logLines,
  plainTemporaryRoot,
  REPOSITORY_ROOT,
  run,
  shimDirectory,
} from './test-helpers/ops.ts';

const CHECKLIST = path.join(REPOSITORY_ROOT, 'scripts/pre-push-checklist.sh');

function git(cwd: string, ...args: string[]) {
  const result = run('git', ['-c', 'user.email=t@example.org', '-c', 'user.name=t', ...args], {
    cwd,
  });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Writes FILES, commits them on dev and publishes dev to a bare origin; returns the work tree. */
function fixture(files: Record<string, string>) {
  const root = plainTemporaryRoot('pre-push');
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  git(root, 'init', '-q', '--bare', origin);
  git(root, 'init', '-q', '-b', 'dev', work);
  mkdirSync(path.join(work, 'scripts'), { recursive: true });
  copyFileSync(CHECKLIST, path.join(work, 'scripts/pre-push-checklist.sh'));
  mkdirSync(path.join(work, '.github'));
  writeFileSync(path.join(work, '.github/gitleaks.toml'), '');
  writeFileSync(path.join(work, 'package.json'), '{"engines":{"node":">=1"}}\n');
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
    writeFileSync(path.join(work, name), content);
  }
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', '-q', 'origin', 'dev');
  return { root, work };
}

/** Shim `pnpm` that logs its calls and answers `turbo ls` with PACKAGES; fails calls matching FAIL. */
function shims(packages: { name: string; path: string }[]) {
  const directory = shimDirectory();
  const answer = JSON.stringify({ packages: { count: packages.length, items: packages } });
  writeFileSync(
    path.join(directory, 'pnpm'),
    [
      '#!/usr/bin/env bash',
      'printf "%s\\n" "$*" >> "$PNPM_LOG"',
      'case "$*" in',
      `  "turbo ls "*) printf '%s\\n' '${answer}' ;;`,
      'esac',
      '[ -n "${FAIL:-}" ] && [[ "$*" == *"$FAIL"* ]] && exit 1',
      'exit 0',
    ].join('\n'),
    { mode: 0o755 },
  );
  writeFileSync(path.join(directory, 'gitleaks'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  chmodSync(path.join(directory, 'gitleaks'), 0o755);
  return directory;
}

function checklist(
  context: ReturnType<typeof fixture>,
  options: {
    packages?: { name: string; path: string }[];
    env?: Record<string, string>;
    input?: string;
  } = {},
) {
  const directory = shims(options.packages ?? []);
  const log = path.join(context.root, 'pnpm.log');
  const result = run('bash', ['scripts/pre-push-checklist.sh'], {
    cwd: context.work,
    input: options.input ?? '',
    env: {
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      PNPM_LOG: log,
      PREPUSH_LOCK_HELD: '1',
      FULL: '',
      ...options.env,
    },
  });
  return { ...result, output: `${result.stdout}${result.stderr}`, pnpm: logLines(log) };
}

const WEB = [{ name: '@squad/web', path: 'apps/web' }];

function branchWith(context: ReturnType<typeof fixture>, files: Record<string, string>) {
  git(context.work, 'switch', '-q', '-c', 'feature/x');
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(context.work, name)), { recursive: true });
    writeFileSync(path.join(context.work, name), content);
  }
  git(context.work, 'add', '-A');
  git(context.work, 'commit', '-q', '-m', 'work');
}

describe('pre-push-checklist.sh', () => {
  it('does not gate a push that leaves dev alone', () => {
    const context = fixture({});
    const result = checklist(context, {
      input: 'refs/heads/feature/x abc refs/heads/feature/x def\n',
    });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /does not update dev/u);
    assert.deepEqual(result.pnpm, []);
  });

  it('lints with biome and scans for secrets, and skips package steps when nothing changed', () => {
    const context = fixture({});
    const result = checklist(context);
    assert.equal(result.status, 0, result.output);
    assert.ok(result.pnpm.includes('exec biome check apps packages scripts --error-on-warnings'));
    assert.match(result.output, /typecheck — skipped/u);
    assert.match(result.output, /pre-push checklist passed/u);
  });

  it('typechecks, lints types and tests the changed packages with their dependents', () => {
    const context = fixture({ 'apps/web/src/a.ts': '1\n' });
    branchWith(context, { 'apps/web/src/a.ts': '2\n' });
    const result = checklist(context, { packages: WEB });
    assert.equal(result.status, 0, result.output);
    assert.ok(
      result.pnpm.some((call) =>
        /^turbo run typecheck --filter=\.\.\.\[[0-9a-f]{40}\]$/u.test(call),
      ),
    );
    assert.ok(
      result.pnpm.some((call) =>
        /^turbo run lint:types --filter=\.\.\.\[[0-9a-f]{40}\]$/u.test(call),
      ),
    );
    assert.ok(result.pnpm.includes('turbo run test --concurrency=2 --filter=@squad/web'));
    assert.ok(
      result.pnpm.includes(
        'exec tsx --test scripts/env-docs.test.ts scripts/images.test.ts scripts/toolchain.test.ts',
      ),
    );
    assert.ok(!result.pnpm.includes('test:scripts'));
  });

  it('runs the whole operations-script suite and the scripts typecheck when scripts change', () => {
    const context = fixture({ 'scripts/helper.ts': '1\n' });
    branchWith(context, { 'scripts/helper.ts': '2\n' });
    const result = checklist(context, { packages: [] });
    assert.equal(result.status, 0, result.output);
    assert.ok(result.pnpm.includes('typecheck:scripts'));
    assert.ok(result.pnpm.includes('test:scripts'));
  });

  it('runs the operations-script suite for infrastructure and workflow changes too', () => {
    const context = fixture({ 'infrastructure/caddy/Caddyfile': 'a\n' });
    branchWith(context, { 'infrastructure/caddy/Caddyfile': 'b\n' });
    const result = checklist(context);
    assert.ok(result.pnpm.includes('test:scripts'), result.output);
  });

  it('blocks the push when a step fails, and names it', () => {
    const context = fixture({ 'apps/web/src/a.ts': '1\n' });
    branchWith(context, { 'apps/web/src/a.ts': '2\n' });
    const result = checklist(context, { packages: WEB, env: { FAIL: 'run typecheck' } });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /pre-push checklist FAILED/u);
    assert.match(result.output, /typecheck \(changed since origin\/dev/u);
  });

  it('FULL=1 runs the full gate without asking turbo which packages changed', () => {
    const context = fixture({});
    const result = checklist(context, { env: { FULL: '1', SKIP_BUILD: '1' } });
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(result.pnpm, [
      'turbo run typecheck',
      'typecheck:scripts',
      'exec biome check . --error-on-warnings',
      'test:scripts',
      'test:cov',
      'turbo run test:mutation',
    ]);
  });
});
