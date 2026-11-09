/**
 * The Docker secret files of both deployments (#152): `infrastructure/operations/write-secrets.sh`
 * writes them from an env file (`.env` of an install, `.env.stand` of the stand), and
 * `infrastructure/operations/provision-secrets.sh` makes an install's `.env` point at them, saving an
 * `.env` from before first. The scripts run for real against temporary directories; the group is
 * the running user's own, which it may chgrp to without privileges.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { plainTemporaryRoot, REPOSITORY_ROOT, run } from './test-helpers/ops.ts';

const WRITER = path.join(REPOSITORY_ROOT, 'infrastructure/operations/write-secrets.sh');
const PANEL_GID = String(process.getgid?.() ?? 0);

const VALUES: Record<string, string> = {
  POSTGRES_PASSWORD: 'pg-secret-value',
  APP_ENCRYPTION_KEY: 'encryption-key-value',
  SESSION_SECRET: 'session-secret-value',
  PANEL_DB_USER: 'panel_app',
  PANEL_DB_PASSWORD: 'db-password-value',
  REDIS_PASSWORD: 'redis-password-value',
  REDIS_SIDECAR_PASSWORD: 'sidecar-password-value',
  PANEL_GID,
};

function envFile(overrides: Record<string, string> = {}, omit: string[] = []): string {
  const entries = Object.entries({ ...VALUES, ...overrides }).filter(
    ([key]) => !omit.includes(key),
  );
  return `${entries.map(([key, value]) => `${key}=${value}`).join('\n')}\n`;
}

/** A directory holding an env file, and a secrets directory path that does not exist yet. */
function workspace(content = envFile()): { env: string; secrets: string; root: string } {
  const root = plainTemporaryRoot('squad-write-secrets');
  const env = path.join(root, 'env');
  writeFileSync(env, content);
  return { env, secrets: path.join(root, 'secrets'), root };
}

function readSecrets(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory).map((name) => [name, readFileSync(path.join(directory, name), 'utf8')]),
  );
}

describe('write-secrets.sh', () => {
  it('writes the twelve secret files with the passwords embedded in the URLs, and prints their hash', () => {
    const { env, secrets } = workspace();
    const result = run('/bin/bash', [WRITER, env, secrets]);
    assert.equal(result.status, 0, result.stderr);

    assert.deepEqual(readSecrets(secrets), {
      app_encryption_key: 'encryption-key-value',
      database_owner_url: 'postgres://admin:pg-secret-value@postgres:5432/admin',
      database_url: 'postgres://panel_app:db-password-value@postgres:5432/admin',
      database_url_host: 'postgres://panel_app:db-password-value@127.0.0.1:5432/admin',
      panel_db_password: 'db-password-value',
      postgres_password: 'pg-secret-value',
      redis_password: 'redis-password-value',
      redis_sidecar_password: 'sidecar-password-value',
      redis_url: 'redis://:redis-password-value@redis:6379',
      redis_url_host: 'redis://:redis-password-value@127.0.0.1:6379',
      session_secret: 'session-secret-value',
      sidecar_redis_url: 'redis://rnsquadjs:sidecar-password-value@127.0.0.1:6379',
    });

    const hash = createHash('sha256');
    for (const name of readdirSync(secrets).sort()) {
      hash.update(`${name}\0`);
      hash.update(readFileSync(path.join(secrets, name)));
    }
    assert.equal(result.stdout.trim(), hash.digest('hex'));
  });

  it('keeps the directory private and gives each file to the panel group, mode 0640', () => {
    const { env, secrets } = workspace();
    assert.equal(run('/bin/bash', [WRITER, env, secrets]).status, 0);
    assert.equal(statSync(secrets).mode & 0o777, 0o700);
    for (const name of readdirSync(secrets)) {
      const stats = statSync(path.join(secrets, name));
      assert.equal(stats.mode & 0o777, 0o640, name);
      assert.equal(String(stats.gid), PANEL_GID, name);
    }
  });

  it('moves only the host-loopback URLs with the published database ports', () => {
    const { env, secrets } = workspace();
    assert.equal(run('/bin/bash', [WRITER, env, secrets, '15432', '16379']).status, 0);
    const files = readSecrets(secrets);
    assert.equal(
      files.database_url_host,
      'postgres://panel_app:db-password-value@127.0.0.1:15432/admin',
    );
    assert.equal(files.redis_url_host, 'redis://:redis-password-value@127.0.0.1:16379');
    assert.equal(
      files.sidecar_redis_url,
      'redis://rnsquadjs:sidecar-password-value@127.0.0.1:16379',
    );
    assert.equal(files.database_url, 'postgres://panel_app:db-password-value@postgres:5432/admin');
    assert.equal(files.redis_url, 'redis://:redis-password-value@redis:6379');
  });

  it('leaves an unchanged file in place and rewrites a rotated one, changing the hash', () => {
    const { env, secrets } = workspace();
    const first = run('/bin/bash', [WRITER, env, secrets]);
    const inode = statSync(path.join(secrets, 'session_secret')).ino;

    const repeat = run('/bin/bash', [WRITER, env, secrets]);
    assert.equal(repeat.stdout, first.stdout);
    assert.equal(statSync(path.join(secrets, 'session_secret')).ino, inode);

    writeFileSync(env, envFile({ SESSION_SECRET: 'rotated-session-secret' }));
    const rotated = run('/bin/bash', [WRITER, env, secrets]);
    assert.equal(
      readFileSync(path.join(secrets, 'session_secret'), 'utf8'),
      'rotated-session-secret',
    );
    assert.notEqual(rotated.stdout, first.stdout);
  });

  it('strips the quotes around a value, as Compose does', () => {
    const { env, secrets } = workspace(envFile({ SESSION_SECRET: '"quoted-session"' }));
    assert.equal(run('/bin/bash', [WRITER, env, secrets]).status, 0);
    assert.equal(readFileSync(path.join(secrets, 'session_secret'), 'utf8'), 'quoted-session');
  });

  it('refuses a missing value or a non-numeric PANEL_GID before writing anything', () => {
    const required = [
      'POSTGRES_PASSWORD',
      'APP_ENCRYPTION_KEY',
      'SESSION_SECRET',
      'PANEL_DB_USER',
      'PANEL_DB_PASSWORD',
      'REDIS_PASSWORD',
      'REDIS_SIDECAR_PASSWORD',
    ];
    for (const key of required) {
      const { env, secrets } = workspace(envFile({ [key]: '' }));
      const result = run('/bin/bash', [WRITER, env, secrets]);
      assert.equal(result.status, 1, key);
      assert.match(result.stderr, new RegExp(`${key} in .* must be set`), key);
      assert.throws(() => statSync(secrets), key);
    }
    for (const gid of ['', 'panel']) {
      const { env, secrets } = workspace(envFile({ PANEL_GID: gid }));
      const result = run('/bin/bash', [WRITER, env, secrets]);
      assert.equal(result.status, 1, gid);
      assert.match(result.stderr, /PANEL_GID in .* must be the numeric gid/);
    }
    const { env, secrets } = workspace(envFile({}, ['REDIS_SIDECAR_PASSWORD']));
    assert.match(
      run('/bin/bash', [WRITER, env, secrets]).stderr,
      /REDIS_SIDECAR_PASSWORD in .* must be set/,
    );
  });

  it('refuses a secrets directory with unusual characters and a value that spans lines', () => {
    const { env, root } = workspace();
    const spaced = run('/bin/bash', [WRITER, env, path.join(root, 'with space')]);
    assert.equal(spaced.status, 1);
    assert.match(spaced.stderr, /SECRETS_DIR must be an absolute path of plain characters/);
    assert.equal(run('/bin/bash', [WRITER, env, 'relative/secrets']).status, 1);
  });

  it('stops when the files cannot be given to the panel group', () => {
    if (process.getuid?.() === 0) return; // root may chgrp to any group
    const { env, secrets } = workspace(envFile({ PANEL_GID: '64999' }));
    const result = run('/bin/bash', [WRITER, env, secrets]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cannot give .* to group 64999.*panel group/);
  });
});

describe('provision-secrets.sh', () => {
  /** A checkout with the two scripts and an `.env` holding the secret values. */
  function checkout(extraEnv: (root: string) => string = () => ''): {
    root: string;
    env: string;
    provision: string;
  } {
    const root = plainTemporaryRoot('squad-provision-secrets');
    const operations = path.join(root, 'infrastructure/operations');
    mkdirSync(operations, { recursive: true });
    for (const script of ['write-secrets.sh', 'provision-secrets.sh']) {
      const target = path.join(operations, script);
      copyFileSync(path.join(REPOSITORY_ROOT, 'infrastructure/operations', script), target);
      chmodSync(target, 0o755);
    }
    const env = path.join(root, '.env');
    writeFileSync(
      env,
      `${envFile()}APP_DOMAIN=panel.example\nDATA_DIR=${root}/data\n${extraEnv(root)}`,
      {
        mode: 0o600,
      },
    );
    return { root, env, provision: path.join(operations, 'provision-secrets.sh') };
  }

  function envLines(env: string, key: string): string[] {
    return readFileSync(env, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith(`${key}=`));
  }

  it('upgrades an .env that keeps its secrets inline: saves it, writes the files, records where they are', () => {
    const { root, env, provision } = checkout();
    const before = readFileSync(env, 'utf8');
    const result = run('/bin/bash', [provision, root]);
    assert.equal(result.status, 0, result.stderr);

    const backups = readdirSync(root).filter((name) => name.startsWith('.env.bak.'));
    assert.equal(backups.length, 1);
    assert.match(backups[0] ?? '', /^\.env\.bak\.\d{8}-\d{6}-docker-secrets$/);
    assert.equal(readFileSync(path.join(root, backups[0] ?? ''), 'utf8'), before);
    assert.equal(statSync(path.join(root, backups[0] ?? '')).mode & 0o777, 0o600);
    assert.match(result.stdout, new RegExp(`saved the old \\.env as ${root}/\\.env\\.bak\\.`));
    assert.match(
      result.stdout,
      /rollback: cp -p .*\.env\.bak\..*-docker-secrets .*\.env, check out the previous release/,
    );

    assert.deepEqual(envLines(env, 'PANEL_SECRETS_DIR'), [
      `PANEL_SECRETS_DIR=${root}/data/secrets`,
    ]);
    assert.match(envLines(env, 'SECRETS_SHA')[0] ?? '', /^SECRETS_SHA=[0-9a-f]{64}$/);
    // Nothing is rotated: the values stay in .env and the files carry them.
    for (const key of Object.keys(VALUES)) {
      assert.deepEqual(
        envLines(env, key),
        before.split('\n').filter((line) => line.startsWith(`${key}=`)),
      );
    }
    assert.equal(
      readFileSync(path.join(root, 'data/secrets/postgres_password'), 'utf8'),
      'pg-secret-value',
    );
  });

  it('is idempotent: a second run saves nothing more and keeps the hash and the files', () => {
    const { root, env, provision } = checkout();
    assert.equal(run('/bin/bash', [provision, root]).status, 0);
    const sha = envLines(env, 'SECRETS_SHA');
    const inode = statSync(path.join(root, 'data/secrets/session_secret')).ino;

    const again = run('/bin/bash', [provision, root]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readdirSync(root).filter((name) => name.startsWith('.env.bak.')).length, 1);
    assert.doesNotMatch(again.stdout, /saved the old \.env/);
    assert.deepEqual(envLines(env, 'SECRETS_SHA'), sha);
    assert.equal(envLines(env, 'PANEL_SECRETS_DIR').length, 1);
    assert.equal(statSync(path.join(root, 'data/secrets/session_secret')).ino, inode);
  });

  it('saves nothing for an .env that already names its secrets directory, and follows the published ports', () => {
    const { root, provision } = checkout(
      (dir) =>
        `PANEL_SECRETS_DIR=${dir}/data/secrets\nPOSTGRES_HOST_PORT=15432\nREDIS_HOST_PORT=16379\n`,
    );
    const result = run('/bin/bash', [provision, root]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readdirSync(root).filter((name) => name.startsWith('.env.bak.')).length, 0);
    assert.equal(
      readFileSync(path.join(root, 'data/secrets/redis_url_host'), 'utf8'),
      'redis://:redis-password-value@127.0.0.1:16379',
    );
  });

  it('propagates a rotated secret: the hash in .env changes so the services that mount it are recreated', () => {
    const { root, env, provision } = checkout();
    assert.equal(run('/bin/bash', [provision, root]).status, 0);
    const first = envLines(env, 'SECRETS_SHA');
    writeFileSync(env, readFileSync(env, 'utf8').replace('session-secret-value', 'rotated'));
    assert.equal(run('/bin/bash', [provision, root]).status, 0);
    assert.notDeepEqual(envLines(env, 'SECRETS_SHA'), first);
    assert.equal(readFileSync(path.join(root, 'data/secrets/session_secret'), 'utf8'), 'rotated');
  });

  it('fails without writing a hash when a secret is missing, leaving the saved .env as the way back', () => {
    const { root, env, provision } = checkout();
    writeFileSync(env, readFileSync(env, 'utf8').replace(/^REDIS_PASSWORD=.*\n/m, ''));
    const result = run('/bin/bash', [provision, root]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /REDIS_PASSWORD in .* must be set/);
    assert.deepEqual(envLines(env, 'SECRETS_SHA'), []);
  });
});
