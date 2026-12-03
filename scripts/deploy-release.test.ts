import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const SCRIPT = readFileSync(
  path.join(REPOSITORY_ROOT, 'infrastructure/operations/deploy-release.sh'),
  'utf8',
);
const roots: string[] = [];
const CADDYFILE = 'infrastructure/caddy/Caddyfile';
const TRACKED_CADDYFILE = 'calc.{$APP_DOMAIN} {\n}\n';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Git exports these to its hooks (from a linked worktree too), so under the pre-push checklist
// they name this repository and the fixture's git commands would run against it instead.
const GIT_LOCATION_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
];

function git(cwd: string, ...args: string[]): string {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARIABLES) delete env[name];
  const result = spawnSync(
    'git',
    ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args],
    { cwd, encoding: 'utf8', env },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/**
 * A checkout holding deploy-release.sh and a fake deploy-stand.sh that records
 * its environment, an app directory with state that must survive the sync, and
 * a `docker` stub whose image ids come from STUB_IDS ("<image>=<id> …").
 */
function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'deploy-release-'));
  roots.push(root);
  const src = path.join(root, 'src');
  const app = path.join(root, 'app');
  const bin = path.join(root, 'bin');
  for (const directory of [path.join(src, 'infrastructure/operations'), app, bin])
    mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(src, 'infrastructure/operations/deploy-release.sh'), SCRIPT);
  writeFileSync(
    path.join(src, 'infrastructure/operations/deploy-stand.sh'),
    'env | grep -E "^(APP_DIR|RELEASE_SHA|[A-Z]+_IMAGE)=" | sort > "$STAND_ENV"\n',
  );
  writeFileSync(path.join(src, 'README.md'), 'release\n');
  mkdirSync(path.join(src, 'infrastructure/caddy'), { recursive: true });
  writeFileSync(path.join(src, CADDYFILE), TRACKED_CADDYFILE);
  git(src, 'init', '--quiet');
  git(src, 'add', '.');
  git(src, 'commit', '--quiet', '-m', 'release');
  writeFileSync(path.join(app, '.env.stand'), 'SECRET=kept\n');
  writeFileSync(path.join(app, '.release.env'), 'RELEASE_SHA=old\n');
  writeFileSync(path.join(app, 'stale-file'), 'removed by the sync\n');
  // The stand host keeps the data of earlier releases (databases, game files, backups) here.
  mkdirSync(path.join(app, 'data/postgres'), { recursive: true });
  writeFileSync(path.join(app, 'data/postgres/PG_VERSION'), '18\n');
  const docker = path.join(bin, 'docker');
  writeFileSync(
    docker,
    [
      '#!/usr/bin/env bash',
      'printf "%s\\n" "$*" >> "$DOCKER_LOG"',
      'if [ "$1 $2" = "image inspect" ]; then',
      '  ref=${@: -1}; name=${ref#squad-panel/}; name=${name%%:*}',
      '  for pair in $STUB_IDS; do [ "${pair%%=*}" = "$name" ] && { echo "${pair#*=}"; exit 0; }; done',
      '  exit 1',
      'fi',
    ].join('\n'),
  );
  chmodSync(docker, 0o755);
  return { root, src, app, bin, sha: git(src, 'rev-parse', 'HEAD') };
}

const id = (character: string) => `sha256:${character.repeat(64)}`;
const ALL_IDS = `web=${id('b')} caddy=${id('d')}`;

function release(env: {
  sha?: string;
  ids?: string;
  appGit?: boolean;
  /** The Caddyfile on the host and the one the last release recorded. */
  hostCaddyfile?: { live: string; recorded: string };
}) {
  const context = setup();
  if (env.hostCaddyfile) {
    mkdirSync(path.join(context.app, 'infrastructure/caddy'), { recursive: true });
    writeFileSync(path.join(context.app, CADDYFILE), env.hostCaddyfile.live);
    writeFileSync(
      path.join(context.app, '.release.env'),
      `RELEASE_SHA=old\nCADDYFILE_SHA=${sha256(env.hostCaddyfile.recorded)}\n`,
    );
  }
  if (env.appGit) {
    mkdirSync(path.join(context.app, '.git'));
    writeFileSync(path.join(context.app, '.git/HEAD'), 'ref: refs/heads/master\n');
  }
  const result = spawnSync(
    'bash',
    [path.join(context.src, 'infrastructure/operations/deploy-release.sh')],
    {
      cwd: context.src,
      encoding: 'utf8',
      env: {
        PATH: `${context.bin}:/usr/bin:/bin`,
        HOME: context.root,
        PANEL_APP_DIR: context.app,
        RELEASE_SHA: env.sha ?? context.sha,
        STUB_IDS: env.ids ?? ALL_IDS,
        DOCKER_LOG: path.join(context.root, 'docker.log'),
        STAND_ENV: path.join(context.root, 'stand.env'),
      },
    },
  );
  const read = (file: string) => {
    try {
      return readFileSync(path.join(context.root, file), 'utf8');
    } catch {
      return '';
    }
  };
  return {
    ...context,
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    docker: read('docker.log').trim().split('\n').filter(Boolean),
    standEnv: read('stand.env'),
  };
}

describe('deploy-release.sh', () => {
  it('tags every image by its content and hands content tags to deploy-stand.sh', () => {
    const run = release({});
    assert.equal(run.status, 0, run.output);
    assert.equal(
      run.standEnv,
      [
        `APP_DIR=${run.app}`,
        `CADDY_IMAGE=squad-panel/caddy:img-${'d'.repeat(20)}`,
        `RELEASE_SHA=${run.sha}`,
        `WEB_IMAGE=squad-panel/web:img-${'b'.repeat(20)}`,
        '',
      ].join('\n'),
    );
    assert.ok(run.docker.includes(`tag ${id('b')} squad-panel/web:img-${'b'.repeat(20)}`));
    assert.ok(run.docker.includes(`image rm squad-panel/caddy:${run.sha}`));
  });

  it('syncs the checkout but keeps the env files and release records', () => {
    const run = release({});
    assert.equal(run.status, 0, run.output);
    assert.equal(readFileSync(path.join(run.app, 'README.md'), 'utf8'), 'release\n');
    assert.equal(readFileSync(path.join(run.app, '.env.stand'), 'utf8'), 'SECRET=kept\n');
    assert.equal(readFileSync(path.join(run.app, '.release.env'), 'utf8'), 'RELEASE_SHA=old\n');
    assert.throws(() => readFileSync(path.join(run.app, 'stale-file')));
    assert.throws(() => readFileSync(path.join(run.app, '.git/HEAD')));
  });

  it('never deletes the data directory of the stand host', () => {
    const run = release({});
    assert.equal(run.status, 0, run.output);
    assert.equal(readFileSync(path.join(run.app, 'data/postgres/PG_VERSION'), 'utf8'), '18\n');
  });

  it('refuses a release commit other than the checkout', () => {
    const run = release({ sha: 'f'.repeat(40) });
    assert.notEqual(run.status, 0);
    assert.match(run.output, /the checkout is at/u);
    assert.equal(run.standEnv, '');
  });

  it('refuses an app directory that holds a .git before touching an image or the stand', () => {
    const run = release({ appGit: true });
    assert.notEqual(run.status, 0);
    assert.match(run.output, /holds a \.git directory/u);
    assert.match(run.output, /mkdir -p ~\/backups && mv /u);
    assert.deepEqual(run.docker, []);
    assert.equal(run.standEnv, '');
    assert.equal(readFileSync(path.join(run.app, '.git/HEAD'), 'utf8'), 'ref: refs/heads/master\n');
    assert.equal(readFileSync(path.join(run.app, 'stale-file'), 'utf8'), 'removed by the sync\n');
  });

  it('refuses a malformed release commit', () => {
    const run = release({ sha: 'dev' });
    assert.notEqual(run.status, 0);
    assert.match(run.output, /full 40-character SHA/u);
  });

  it('stops before the stand when an image was not built', () => {
    const run = release({ ids: `web=${id('b')}` });
    assert.notEqual(run.status, 0);
    assert.match(run.output, /squad-panel\/caddy:[0-9a-f]{40} is not on this host/u);
    assert.equal(run.standEnv, '');
  });

  it('syncs over a Caddyfile that still matches the one the last release recorded', () => {
    const run = release({ hostCaddyfile: { live: 'old\n', recorded: 'old\n' } });
    assert.equal(run.status, 0, run.output);
    assert.equal(readFileSync(path.join(run.app, CADDYFILE), 'utf8'), TRACKED_CADDYFILE);
  });

  it('syncs over a Caddyfile that already equals the release, whatever the recorded hash (an interrupted sync)', () => {
    const run = release({ hostCaddyfile: { live: TRACKED_CADDYFILE, recorded: 'old\n' } });
    assert.equal(run.status, 0, run.output);
    assert.equal(readFileSync(path.join(run.app, CADDYFILE), 'utf8'), TRACKED_CADDYFILE);
  });

  it('refuses a hand-edited Caddyfile and prints what the sync would have removed', () => {
    const edited = `${TRACKED_CADDYFILE}purepath.{$APP_DOMAIN} {\n}\n`;
    const run = release({ hostCaddyfile: { live: edited, recorded: TRACKED_CADDYFILE } });
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, /was edited on the host/u);
    assert.match(run.output, /^\+purepath\.\{\$APP_DOMAIN\} \{$/mu);
    assert.deepEqual(run.docker, []);
    assert.equal(run.standEnv, '');
    assert.equal(readFileSync(path.join(run.app, CADDYFILE), 'utf8'), edited);
    assert.equal(readFileSync(path.join(run.app, 'stale-file'), 'utf8'), 'removed by the sync\n');
  });
});
