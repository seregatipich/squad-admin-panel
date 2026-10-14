import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  loggingShim,
  logLines,
  REPOSITORY_ROOT,
  run,
  shimDirectory,
  temporaryRoot,
} from './test-helpers/ops.ts';

/**
 * Contract of docker/backup-check.sh, the post-backup integrity check of the
 * restic backup service, run against a stand-in `restic`.
 */
const SCRIPT = path.join(REPOSITORY_ROOT, 'docker/backup-check.sh');

interface Harness {
  env: NodeJS.ProcessEnv;
  log: string;
  statusFile: string;
  lockFile: string;
}

/** `resticExit` is the exit status the stand-in `restic check` reports. */
function harness(resticExit: number, env: NodeJS.ProcessEnv = {}): Harness {
  const root = temporaryRoot('backup-check');
  const shims = shimDirectory();
  loggingShim(shims, 'restic', `exit ${resticExit}`);
  const log = path.join(root, 'commands.log');
  const statusFile = path.join(root, 'backup-check-failed');
  const lockFile = path.join(root, 'backup.lock');
  writeFileSync(lockFile, '');
  return {
    log,
    statusFile,
    lockFile,
    env: {
      OPS_LOG: log,
      PATH: `${shims}:/usr/bin:/bin`,
      BACKUP_CHECK_STATUS_FILE: statusFile,
      BACKUP_LOCK_FILE: lockFile,
      ...env,
    },
  };
}

function isoWeekdayToday(): string {
  return String(new Date().getUTCDay() || 7);
}

function otherWeekday(): string {
  return isoWeekdayToday() === '1' ? '2' : '1';
}

describe('docker/backup-check.sh', { concurrency: true }, () => {
  it('runs a restic check over a data subset and reports success on its due weekday', () => {
    const h = harness(0, { BACKUP_CHECK_WEEKDAY: isoWeekdayToday() });
    const result = run('/bin/bash', [SCRIPT], { env: h.env });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(logLines(h.log), ['restic|check|--read-data-subset=5%']);
    assert.match(result.stdout, /BACKUP_CHECK_OK/);
    assert.equal(existsSync(h.statusFile), false);
  });

  it('does not run on another weekday', () => {
    const h = harness(1, { BACKUP_CHECK_WEEKDAY: otherWeekday() });
    const result = run('/bin/bash', [SCRIPT], { env: h.env });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(logLines(h.log), []);
    assert.match(result.stdout, /not due today/);
  });

  it('checks after every backup with `every` and a configurable subset', () => {
    const h = harness(0, {
      BACKUP_CHECK_WEEKDAY: 'every',
      BACKUP_CHECK_READ_DATA_SUBSET: '1/10',
    });
    const result = run('/bin/bash', [SCRIPT], { env: h.env });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(logLines(h.log), ['restic|check|--read-data-subset=1/10']);
  });

  it('is skipped entirely with `off`', () => {
    const h = harness(1, { BACKUP_CHECK_WEEKDAY: 'off' });
    const result = run('/bin/bash', [SCRIPT], { env: h.env });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(logLines(h.log), []);
  });

  it('fails loudly when the check fails: non-zero exit, BACKUP_CHECK_FAILED, failure marker, lock released', () => {
    const h = harness(1, { BACKUP_CHECK_WEEKDAY: 'every' });
    const result = run('/bin/bash', [SCRIPT], { env: h.env });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^BACKUP_CHECK_FAILED: restic check reported repository errors/m);
    assert.equal(existsSync(h.statusFile), true);
    assert.equal(existsSync(h.lockFile), false, 'a stale lock would make every later backup skip');
  });

  it('clears the failure marker once a later check passes', () => {
    const h = harness(0, { BACKUP_CHECK_WEEKDAY: 'every' });
    writeFileSync(h.statusFile, '');
    const result = run('/bin/bash', [SCRIPT], { env: h.env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(h.statusFile), false);
  });

  it('keeps the failure marker on a day the check is not due', () => {
    const h = harness(0, { BACKUP_CHECK_WEEKDAY: otherWeekday() });
    writeFileSync(h.statusFile, '');
    const result = run('/bin/bash', [SCRIPT], { env: h.env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(h.statusFile), true);
  });

  it('refuses an invalid schedule instead of silently never checking', () => {
    for (const setting of ['0', '8', 'weekly', 'Sunday']) {
      const h = harness(0, { BACKUP_CHECK_WEEKDAY: setting });
      const result = run('/bin/bash', [SCRIPT], { env: h.env });
      assert.equal(result.status, 1, setting);
      assert.match(result.stderr, /BACKUP_CHECK_FAILED: BACKUP_CHECK_WEEKDAY must be 1-7/);
      assert.deepEqual(logLines(h.log), [], setting);
    }
  });

  it('is wired as the backup services post-success command with the check settings', () => {
    // Both deployments extend this backup service (scripts/infra.test.ts checks the extends).
    const compose = readFileSync(path.join(REPOSITORY_ROOT, 'docker/compose.base.yml'), 'utf8');
    assert.match(compose, /POST_COMMANDS_SUCCESS: \/usr\/local\/bin\/backup-check/);
    assert.match(compose, /BACKUP_CHECK_WEEKDAY: \$\{BACKUP_CHECK_WEEKDAY:-7\}/);
    const dockerfile = readFileSync(path.join(REPOSITORY_ROOT, 'docker/restic.Dockerfile'), 'utf8');
    assert.match(dockerfile, /COPY docker\/backup-check\.sh \/usr\/local\/bin\/backup-check/);
  });
});
