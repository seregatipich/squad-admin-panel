import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  copyScript,
  loggingShim,
  logLines,
  run,
  shimDirectory,
  temporaryRoot,
} from './test-helpers/ops.ts';

/** `scripts/throwaway-test-db.sh` run against docker and pnpm stand-ins, never the real Docker. */
describe('throwaway-test-db.sh', () => {
  const dockerPorts = [
    'case "$1" in',
    '  start) exit 1 ;;',
    '  port) case "$2" in pg-*) echo 127.0.0.1:55432 ;; *) echo 127.0.0.1:56379 ;; esac ;;',
    'esac',
    'exit 0',
  ].join('\n');

  function provision(options: { dockerBody?: string; failOn?: string } = {}) {
    const { root, script } = copyScript('scripts/throwaway-test-db.sh');
    const shims = shimDirectory();
    const log = path.join(temporaryRoot('throwaway-log'), 'commands.log');
    loggingShim(shims, 'docker', options.dockerBody ?? dockerPorts);
    loggingShim(shims, 'pnpm', 'case "$*" in "$FAKE_FAIL_ON"*) exit 37 ;; esac\nexit 0');
    const result = run('bash', [script, 'x'], {
      cwd: root,
      env: {
        OPS_LOG: log,
        PATH: `${shims}:${process.env.PATH}`,
        FAKE_FAIL_ON: options.failOn ?? 'no-such-command',
      },
    });
    return {
      result,
      slug: path
        .basename(root)
        .replace(/[^A-Za-z0-9_.-]/g, '-')
        .slice(0, 40),
      log,
    };
  }

  it('prints the four exports for a fresh pair', () => {
    const { result, slug, log } = provision();
    assert.equal(result.status, 0, result.stderr);
    const url = 'postgres://admin:test@127.0.0.1:55432/admin';
    assert.deepEqual(result.stdout.trim().split('\n'), [
      `export DATABASE_URL=${url}`,
      `export TEST_DATABASE_URL=${url}`,
      'export TEST_REDIS_URL=redis://127.0.0.1:56379/8',
      'export REDIS_URL=redis://127.0.0.1:56379/8',
    ]);
    const runs = logLines(log).filter((line) => line.startsWith('docker|run|'));
    assert.equal(runs.length, 2);
    assert.match(runs[0] ?? '', new RegExp(`\\|--name\\|pg-x-${slug}\\|--memory\\|3g\\|`));
    assert.match(runs[1] ?? '', new RegExp(`\\|--name\\|rd-x-${slug}\\|--memory\\|256m\\|`));
  });

  it('exits 3 when the migration fails', () => {
    const { result } = provision({ failOn: '--filter @squad/db migrate' });
    assert.equal(result.status, 3, result.stderr);
    assert.equal(result.stdout, '');
  });

  it('exits 2 without a Docker daemon', () => {
    const { result } = provision({ dockerBody: 'exit 1' });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '');
  });
});
