import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  type CommandResult,
  copyScript,
  executable,
  loggingShim,
  logLines,
  run,
  shimDirectory,
  temporaryRoot,
} from './test-helpers/ops.ts';

const STAND_INPUTS = [
  '.env.stand',
  '.release.env',
  'infrastructure/docker/compose.base.yml',
  'infrastructure/docker/compose.stand.yml',
  'infrastructure/operations/restore.sh',
];

interface SyncFixture {
  checkout: string;
  target: string;
  log: string;
  /** Runs the sync once with a fresh command log. */
  sync(env?: NodeJS.ProcessEnv): CommandResult & { commands: string[] };
}

/**
 * A stand checkout (no `.env`, `.env.stand` and the stand compose file present) holding the
 * script, plus files the mirror must leave out. `install -d` and `chown` are shims that log their
 * argv; `install -d` creates the directory with the requested mode but without the owner, `chown`
 * does nothing, and `chmod` logs and then runs, so a test reads both the calls and their result.
 * `cp` swaps the source named by SWAP_TO_SYMLINK for a symlink just before it copies, the race
 * of an input replaced after the checks. `id -u` answers FAKE_UID (default 0, root).
 */
function syncFixture(): SyncFixture {
  const { root: checkout, script } = copyScript('infrastructure/operations/sync-bridge-inputs.sh');
  const files: Record<string, string> = {
    '.env.stand': 'DATA_DIR=/srv/panel/data\nPOSTGRES_PASSWORD=pg-secret\n',
    '.release.env': 'RELEASE_SHA=one\n',
    '.env.example': 'DATA_DIR=./data\n',
    'infrastructure/docker/compose.stand.yml': [
      'name: squad-admin-panel',
      'services:',
      '  api:',
      '    extends: { file: compose.base.yml, service: api }',
      '  backup:',
      "    extends: { file: 'compose.base.yml', service: backup }",
      '',
    ].join('\n'),
    'infrastructure/docker/compose.base.yml': 'services:\n  api: {}\n  backup: {}\n',
    'infrastructure/docker/compose.yml': 'services: {}\n',
    'infrastructure/docker/compose.local.yml': 'services: {}\n',
    'infrastructure/operations/restore.sh': '#!/usr/bin/env bash\necho restore\n',
    'infrastructure/operations/backup-notes.sh': 'echo not an input\n',
  };
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(checkout, relative)), { recursive: true });
    writeFileSync(path.join(checkout, relative), content);
  }
  const target = path.join(
    temporaryRoot('squad-bridge-mirror'),
    'usr/local/lib/panel-host-bridge/deploy',
  );
  const log = path.join(temporaryRoot('squad-sync-log'), 'commands.log');
  const shims = shimDirectory();
  loggingShim(
    shims,
    'install',
    [
      'mode=0755; directory=0; operands=()',
      'while (($#)); do',
      '  case "$1" in -d) directory=1 ;; -o | -g) shift ;; -m) mode="$2"; shift ;; *) operands+=("$1") ;; esac',
      '  shift',
      'done',
      'if ((directory)); then /bin/mkdir -p "${operands[@]}" && /bin/chmod "$mode" "${operands[@]}"; exit; fi',
      'exit 64',
    ].join('\n'),
  );
  loggingShim(shims, 'chown');
  loggingShim(shims, 'chmod', 'exec /bin/chmod "$@"');
  executable(
    path.join(shims, 'cp'),
    `if [[ -n "\${SWAP_TO_SYMLINK:-}" && "$2" == */"$SWAP_TO_SYMLINK" ]]; then /bin/rm "$2"; /bin/ln -s /etc/hostname "$2"; fi; exec /bin/cp "$@"`,
  );
  executable(
    path.join(shims, 'id'),
    `if [[ "$*" == -u ]]; then printf '%s\\n' "\${FAKE_UID:-0}"; else exec /usr/bin/id "$@"; fi`,
  );
  return {
    checkout,
    target,
    log,
    sync(env = {}) {
      rmSync(log, { force: true });
      const result = run('/bin/bash', [script, checkout], {
        env: { OPS_LOG: log, PATH: `${shims}:/usr/bin:/bin`, BRIDGE_INPUTS_DIR: target, ...env },
      });
      return { ...result, commands: logLines(log) };
    },
  };
}

/** Every entry below `directory`, relative to it, sorted; directories end in `/`. */
function tree(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const relative = path.relative(directory, path.join(entry.parentPath, entry.name));
      return entry.isDirectory() ? `${relative}/` : relative;
    })
    .sort();
}

function files(directory: string): string[] {
  return tree(directory).filter((entry) => !entry.endsWith('/'));
}

function mode(file: string): string {
  return (statSync(file).mode & 0o777).toString(8).padStart(4, '0');
}

describe('sync-bridge-inputs.sh: the root-owned mirror of the backup and restore inputs', () => {
  it('mirrors the stand compose file, the file it extends, both env files and restore.sh at their checkout paths', () => {
    const fixture = syncFixture();
    const result = fixture.sync();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(files(fixture.target), STAND_INPUTS);
    for (const relative of STAND_INPUTS) {
      assert.equal(
        readFileSync(path.join(fixture.target, relative), 'utf8'),
        readFileSync(path.join(fixture.checkout, relative), 'utf8'),
        relative,
      );
    }
  });

  it('installs every input root:root, compose files and restore.sh 0644, env files 0600, directories 0755', () => {
    const fixture = syncFixture();
    const result = fixture.sync();
    assert.equal(result.status, 0, result.stderr);
    for (const relative of STAND_INPUTS) {
      const expected = relative.startsWith('.env') || relative === '.release.env' ? '0600' : '0644';
      const staged = `${path.join(fixture.target, relative)}.sync.`;
      for (const call of [`chown|root:root|${staged}`, `chmod|${expected}|${staged}`]) {
        assert.ok(
          result.commands.some((line) => line.startsWith(call)),
          `${call}: ${result.commands.join('\n')}`,
        );
      }
      assert.equal(mode(path.join(fixture.target, relative)), expected, relative);
    }
    for (const directory of [
      '..',
      '',
      'infrastructure',
      'infrastructure/docker',
      'infrastructure/operations',
    ]) {
      const absolute = path.join(fixture.target, directory);
      assert.ok(
        result.commands.includes(`install|-d|-o|root|-g|root|-m|0755|${absolute}`),
        `${directory || 'the mirror root'}: ${result.commands.join('\n')}`,
      );
      assert.ok(
        result.commands.indexOf(
          `install|-d|-o|root|-g|root|-m|0755|${path.dirname(fixture.target)}`,
        ) < result.commands.indexOf(`install|-d|-o|root|-g|root|-m|0755|${fixture.target}`),
        'the parent of the mirror is created first',
      );
      assert.equal(mode(absolute), '0755', directory);
    }
  });

  it('follows include entries and nested extends, each relative to the file that names it', () => {
    const fixture = syncFixture();
    const write = (relative: string, content: string) => {
      mkdirSync(path.dirname(path.join(fixture.checkout, relative)), { recursive: true });
      writeFileSync(path.join(fixture.checkout, relative), content);
    };
    write(
      'deploy/main.yml',
      'include:\n  - extra.yml\n  - path: "../shared/more.yml"\nservices: {}\n',
    );
    write('deploy/extra.yml', 'services: {}\n');
    write(
      'shared/more.yml',
      'services:\n  x:\n    extends: { file: nested/base.yml, service: x }\n',
    );
    write('shared/nested/base.yml', 'services:\n  x: {}\n');
    const result = fixture.sync({
      PANEL_COMPOSE_FILE: 'deploy/main.yml',
      PANEL_COMPOSE_ENV_FILES: '.env.stand',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(files(fixture.target), [
      '.env.stand',
      'deploy/extra.yml',
      'deploy/main.yml',
      'infrastructure/operations/restore.sh',
      'shared/more.yml',
      'shared/nested/base.yml',
    ]);
  });

  it('defaults to compose.yml and .env on a base install, the layout the installer picks', () => {
    const fixture = syncFixture();
    writeFileSync(path.join(fixture.checkout, '.env'), 'DATA_DIR=/opt/panel/data\n');
    writeFileSync(
      path.join(fixture.checkout, 'infrastructure/docker/compose.yml'),
      'services:\n  api:\n    extends: { file: compose.base.yml, service: api }\n',
    );
    const result = fixture.sync();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(files(fixture.target), [
      '.env',
      'infrastructure/docker/compose.base.yml',
      'infrastructure/docker/compose.yml',
      'infrastructure/operations/restore.sh',
    ]);
  });

  it('replaces a changed .release.env on a second run and leaves no temporary file', () => {
    const fixture = syncFixture();
    assert.equal(fixture.sync().status, 0);
    const first = tree(fixture.target);
    writeFileSync(path.join(fixture.checkout, '.release.env'), 'RELEASE_SHA=two\n');
    const result = fixture.sync();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readFileSync(path.join(fixture.target, '.release.env'), 'utf8'),
      'RELEASE_SHA=two\n',
    );
    assert.deepEqual(tree(fixture.target), first);
  });

  it('removes what is no longer an input once the new set is in place, such as the .env of a former base install', () => {
    const fixture = syncFixture();
    writeFileSync(path.join(fixture.checkout, '.env'), 'POSTGRES_PASSWORD=old-secret\n');
    assert.equal(fixture.sync().status, 0);
    assert.ok(files(fixture.target).includes('.env'));
    mkdirSync(path.join(fixture.target, 'stale'), { recursive: true });
    writeFileSync(path.join(fixture.target, 'stale/old.yml'), 'services: {}\n');
    rmSync(path.join(fixture.checkout, '.env'));
    const result = fixture.sync();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(tree(fixture.target), [
      '.env.stand',
      '.release.env',
      'infrastructure/',
      'infrastructure/docker/',
      'infrastructure/docker/compose.base.yml',
      'infrastructure/docker/compose.stand.yml',
      'infrastructure/operations/',
      'infrastructure/operations/restore.sh',
    ]);
  });

  it('refuses an input swapped for a symlink after the checks and keeps the previous mirror', () => {
    const fixture = syncFixture();
    assert.equal(fixture.sync().status, 0);
    const before = tree(fixture.target);
    const result = fixture.sync({ SWAP_TO_SYMLINK: '.release.env' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\.release\.env changed into a symlink/);
    assert.deepEqual(tree(fixture.target), before);
    assert.equal(
      readFileSync(path.join(fixture.target, '.release.env'), 'utf8'),
      'RELEASE_SHA=one\n',
    );
  });

  it('refuses a mirror directory other than …/panel-host-bridge/deploy, which it would prune', () => {
    const fixture = syncFixture();
    const elsewhere = path.dirname(fixture.target);
    const result = fixture.sync({ BRIDGE_INPUTS_DIR: elsewhere });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must be an absolute path ending in \/panel-host-bridge\/deploy/);
    assert.deepEqual(result.commands, []);
  });

  it('fails on a missing input, naming it, and leaves the previous mirror as it was', () => {
    for (const missing of ['.release.env', 'infrastructure/docker/compose.base.yml']) {
      const fixture = syncFixture();
      assert.equal(fixture.sync().status, 0);
      const before = tree(fixture.target);
      writeFileSync(path.join(fixture.checkout, '.env.stand'), 'DATA_DIR=/changed\n');
      rmSync(path.join(fixture.checkout, missing));
      const result = fixture.sync();
      assert.equal(result.status, 1, missing);
      assert.match(result.stderr, new RegExp(missing.replaceAll('.', '\\.')));
      assert.deepEqual(tree(fixture.target), before, missing);
      assert.equal(
        readFileSync(path.join(fixture.target, '.env.stand'), 'utf8'),
        'DATA_DIR=/srv/panel/data\nPOSTGRES_PASSWORD=pg-secret\n',
        missing,
      );
      assert.deepEqual(result.commands, [], missing);
    }
  });

  it('refuses an input outside the checkout, an absolute path or a symlink, before installing anything', () => {
    const cases: Array<[string, (fixture: SyncFixture) => NodeJS.ProcessEnv, RegExp]> = [
      [
        'an extends that leaves the checkout',
        ({ checkout }) => {
          writeFileSync(
            path.join(checkout, 'infrastructure/docker/compose.base.yml'),
            'services:\n  api:\n    extends: { file: ../../../outside.yml, service: api }\n',
          );
          return {};
        },
        /\.\.\/\.\.\/\.\.\/outside\.yml.*outside/,
      ],
      [
        'an absolute compose file',
        () => ({ PANEL_COMPOSE_FILE: '/etc/compose.yml' }),
        /\/etc\/compose\.yml/,
      ],
      [
        'an env file that leaves the checkout',
        () => ({ PANEL_COMPOSE_ENV_FILES: '.env.stand,../.env' }),
        /\.\.\/\.env/,
      ],
      ['an empty env file entry', () => ({ PANEL_COMPOSE_ENV_FILES: '.env.stand,' }), /empty/],
      [
        'a symlinked env file',
        ({ checkout }) => {
          rmSync(path.join(checkout, '.release.env'));
          symlinkSync('/etc/hostname', path.join(checkout, '.release.env'));
          return {};
        },
        /\.release\.env.*symlink/,
      ],
      [
        'an env_file the mirror would not carry',
        ({ checkout }) => {
          writeFileSync(
            path.join(checkout, 'infrastructure/docker/compose.base.yml'),
            'services:\n  api:\n    env_file: ../../.env.extra\n',
          );
          return {};
        },
        /env_file/,
      ],
    ];
    for (const [name, prepare, message] of cases) {
      const fixture = syncFixture();
      const result = fixture.sync(prepare(fixture));
      assert.equal(result.status, 1, name);
      assert.match(result.stderr, message, name);
      assert.deepEqual(result.commands, [], name);
      assert.equal(existsSync(fixture.target), false, name);
    }
  });

  it('refuses to run as anyone but root', () => {
    const fixture = syncFixture();
    const result = fixture.sync({ FAKE_UID: '1000' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must run as root/);
    assert.deepEqual(result.commands, []);
    assert.equal(existsSync(fixture.target), false);
  });
});
