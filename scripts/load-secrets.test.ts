/**
 * Contract of `infrastructure/docker/load-secrets-entrypoint.sh`, the entrypoint of the api and worker images:
 * it exports NAME from the file NAME_FILE names and execs the command, for a fixed list of
 * variables, and leaves a deployment that sets NAME directly (an install) untouched. It runs
 * here for real under `sh` against files in a temporary directory.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { plainTemporaryRoot, REPOSITORY_ROOT } from './test-helpers/ops.ts';

const LOADER = path.join(REPOSITORY_ROOT, 'infrastructure/docker/load-secrets-entrypoint.sh');
const LOADED = [
  'DATABASE_URL',
  'REDIS_URL',
  'SIDECAR_REDIS_URL',
  'APP_ENCRYPTION_KEY',
  'SESSION_SECRET',
  'PANEL_DB_PASSWORD',
];

/** Runs the loader with only `env` set, then `sh -c SCRIPT`. */
function load(env: Record<string, string>, script: string) {
  return spawnSync('sh', [LOADER, 'sh', '-c', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
  });
}

describe('the secret loader entrypoint', () => {
  const directory = plainTemporaryRoot('squad-load-secrets');
  const file = (name: string, content: string): string => {
    const target = path.join(directory, name);
    writeFileSync(target, content);
    return target;
  };

  it('execs the command untouched when no NAME_FILE is set', () => {
    const result = load(
      { DATABASE_URL: 'postgres://inline', LOG_FILE: '/tmp/not-a-secret' },
      'printf "%s|%s" "$DATABASE_URL" "${LOG_FILE:-}"',
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'postgres://inline|/tmp/not-a-secret');
  });

  it('exports each listed variable from its file and drops the NAME_FILE variable', () => {
    for (const name of LOADED) {
      const result = load(
        { [`${name}_FILE`]: file(name, `value-of-${name}`) },
        `printf "%s|%s" "$${name}" "\${${name}_FILE:-unset}"`,
      );
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      assert.equal(result.stdout, `value-of-${name}|unset`, name);
    }
  });

  it('loads several variables at once', () => {
    const env = Object.fromEntries(LOADED.map((name) => [`${name}_FILE`, file(name, `v-${name}`)]));
    const result = load(env, `printf "%s," ${LOADED.map((name) => `"$${name}"`).join(' ')}`);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${LOADED.map((name) => `v-${name}`).join(',')},`);
  });

  it('keeps the characters of the value and drops the trailing newline of the file', () => {
    const value = 'redis://:p=a$s s"w\'o`rd\\@host:6379/0?x=1&y=2';
    const result = load(
      { REDIS_URL_FILE: file('special', `${value}\n`) },
      'printf "%s" "$REDIS_URL"',
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, value);
  });

  it('leaves a variable alone whose NAME_FILE is empty', () => {
    const result = load({ SESSION_SECRET_FILE: '' }, 'printf "[%s]" "${SESSION_SECRET:-}"');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '[]');
  });

  it('ignores a *_FILE variable that is not on its list', () => {
    const result = load(
      { STEAM_API_KEY_FILE: file('steam', 'secret') },
      'printf "[%s|%s]" "${STEAM_API_KEY:-}" "$STEAM_API_KEY_FILE"',
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `[|${path.join(directory, 'steam')}]`);
  });

  it('refuses NAME and NAME_FILE together, without running the command', () => {
    const result = load(
      { SESSION_SECRET: 'inline', SESSION_SECRET_FILE: file('both', 'from-file') },
      'echo ran',
    );
    assert.equal(result.status, 64);
    assert.match(result.stderr, /SESSION_SECRET and SESSION_SECRET_FILE are both set/);
    assert.equal(result.stdout, '');
  });

  it('refuses a file that is missing or unreadable, without running the command', () => {
    const missing = load({ DATABASE_URL_FILE: path.join(directory, 'absent') }, 'echo ran');
    assert.equal(missing.status, 66);
    assert.match(missing.stderr, /DATABASE_URL_FILE=.*absent is not a readable file/);
    assert.equal(missing.stdout, '');

    const locked = file('locked', 'x');
    chmodSync(locked, 0o000);
    const unreadable = load({ DATABASE_URL_FILE: locked }, 'echo ran');
    // root reads any file; everyone else must be refused.
    if (process.getuid?.() !== 0) {
      assert.equal(unreadable.status, 66);
      assert.equal(unreadable.stdout, '');
    }
  });

  it('passes the arguments and the exit code of the command through', () => {
    const result = spawnSync(
      'sh',
      [LOADER, 'sh', '-c', 'printf "%s|%s" "$0" "$1"; exit 7', 'a b', 'c'],
      {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      },
    );
    assert.equal(result.status, 7);
    assert.equal(result.stdout, 'a b|c');
  });
});
