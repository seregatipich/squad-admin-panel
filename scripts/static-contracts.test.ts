import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { REPOSITORY_ROOT, run } from './test-helpers/ops.ts';

const OPERATIONS_SCRIPTS = [
  'scripts/bootstrap.sh',
  'scripts/deploy-stand.sh',
  'scripts/rollback-stand.sh',
  'scripts/deploy-release.sh',
  'scripts/install-ci-runner.sh',
  'scripts/smoke-test-images.sh',
  'scripts/install-host-bridge.sh',
  'scripts/rebuild.sh',
  'scripts/restore.sh',
  'scripts/uninstall.sh',
  'scripts/verify-bridge.sh',
] as const;

describe('operation script static contracts', () => {
  for (const relativePath of OPERATIONS_SCRIPTS) {
    it(`${relativePath} is valid strict-mode Bash`, () => {
      const file = path.join(REPOSITORY_ROOT, relativePath);
      const syntax = run('/bin/bash', ['-n', file]);
      assert.equal(syntax.status, 0, syntax.stderr);
      const source = readFileSync(file, 'utf8');
      assert.match(source, /^#!\/usr\/bin\/env bash\n/);
      assert.match(source, /^set -[^\n]*e[^\n]*u[^\n]*pipefail/m);
    });
  }

  it('destructive rebuild and uninstall flows retain explicit confirmations', () => {
    const rebuild = readFileSync(path.join(REPOSITORY_ROOT, 'scripts/rebuild.sh'), 'utf8');
    const uninstall = readFileSync(path.join(REPOSITORY_ROOT, 'scripts/uninstall.sh'), 'utf8');
    assert.match(rebuild, /Type 'rebuild' to confirm/);
    assert.match(rebuild, /\[\[ "\$answer" == "rebuild" \]\]/);
    assert.match(uninstall, /\[y\/N\]/);
    assert.match(uninstall, /\^\[yY\]\$/);
  });

  it('wires every script contract after database migrations in CI', () => {
    const packageJson = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, 'package.json'), 'utf8'),
    ) as { scripts?: Record<string, string> };
    const testScripts = packageJson.scripts?.['test:scripts'] ?? '';
    assert.match(testScripts, /--test-concurrency=1/);
    // The compose, Dockerfile and dependency contracts under scripts/infra-contracts
    // are vitest suites that read repository files and need no database.
    assert.match(testScripts, /vitest run --root scripts\/infra-contracts/);
    // Every `scripts/*.test.ts` runs: the script takes a glob, so a new contract file needs no
    // registration (a list kept by hand once left a suite out of CI unnoticed).
    assert.match(testScripts, /"scripts\/\*\.test\.ts"/);

    const workflow = readFileSync(path.join(REPOSITORY_ROOT, '.github/workflows/ci.yml'), 'utf8');
    // The script contracts run against a migrated schema, in the job that owns the database.
    const testJob = workflow.slice(workflow.indexOf('\n  test:\n'));
    const migrations = testJob.indexOf('run: pnpm --filter @squad/db migrate');
    const scriptTests = testJob.indexOf('run: pnpm test:scripts');
    assert.ok(
      migrations >= 0 && scriptTests > migrations,
      'ci.yml does not migrate before pnpm test:scripts',
    );
  });
});

describe('infra hardening contracts (#47)', () => {
  const read = (relativePath: string) =>
    readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8');

  it('install-host-bridge points the bridge backup RPCs at the deploy directory and its compose file', () => {
    const installer = read('scripts/install-host-bridge.sh');
    const dropIn = installer.slice(
      installer.indexOf('panel-host-bridge.service.d/install.conf" <<EOF'),
    );
    assert.match(dropIn, /\nEnvironment=PANEL_COMPOSE_DIR=\$\{REPO_DIR\}\n/);
    assert.match(dropIn, /\nEnvironment=PANEL_COMPOSE_FILE=\$\{PANEL_COMPOSE_FILE\}\n/);
    assert.match(dropIn, /\nEnvironment=PANEL_COMPOSE_ENV_FILES=\$\{PANEL_COMPOSE_ENV_FILES\}\n/);
    assert.match(installer, /PANEL_COMPOSE_FILE="\$\{PANEL_COMPOSE_FILE:-docker\/compose\.yml\}"/);
    assert.match(installer, /PANEL_COMPOSE_ENV_FILES="\$\{PANEL_COMPOSE_ENV_FILES:-\.env\}"/);
  });

  it('install-host-bridge creates the media directory the api and media-publisher bind', () => {
    const installer = read('scripts/install-host-bridge.sh');
    assert.match(installer, /"\$\{DATA_DIR\}\/media" \\/);
  });

  it('bootstrap generates the restic password and the least-privilege database login', () => {
    const bootstrap = read('scripts/bootstrap.sh');
    const envBlock = bootstrap.slice(bootstrap.indexOf('cat > "${REPO}/.env" <<EOF'));
    assert.match(envBlock, /\nRESTIC_PASSWORD=\$\{RESTIC_PW\}\n/);
    assert.match(envBlock, /\nPANEL_DB_USER=panel_app\n/);
    assert.match(envBlock, /\nPANEL_DB_PASSWORD=\$\{APP_DB_PW\}\n/);
    assert.match(bootstrap, /RESTIC_PW=\$\(openssl rand -hex 32\)/);
    assert.match(bootstrap, /APP_DB_PW=\$\(openssl rand -hex 32\)/);
  });

  it('restore.sh loads the restored RDB into a one-off server that takes the redis password', () => {
    const restore = read('scripts/restore.sh');
    assert.match(
      restore,
      /redis-server --dir \/data --dbfilename dump\.rdb --appendonly no --save "" --requirepass "\$REDISCLI_AUTH" &/,
    );
  });
});
