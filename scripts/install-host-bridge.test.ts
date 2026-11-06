import assert from 'node:assert/strict';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  copyScript,
  executable,
  loggingShim,
  logLines,
  REPOSITORY_ROOT,
  run,
  shimDirectory,
} from './test-helpers/ops.ts';

const TRY_RESTART = 'systemctl|try-restart|panel-host-bridge.service';
const WORKER_ROLES = ['log-ingest', 'config-sync', 'metrics-sampler', 'scheduler'];
const fakeFilesystems: string[] = [];

after(() => {
  for (const directory of fakeFilesystems) rmSync(directory, { recursive: true, force: true });
});

interface InstallerFixture {
  repository: string;
  binarySource: string;
  installedDropIn: string;
  /** Where the fake filesystem keeps the installed tmpfiles.d snippet. */
  installedTmpfiles: string;
  /** The fake filesystem's copy of the bridge's mirror of the backup inputs. */
  mirror: string;
  /** Runs the installer to the end and returns the logged host commands. */
  install(options?: { sudoUser?: string; env?: NodeJS.ProcessEnv }): {
    status: number | null;
    stderr: string;
    commands: string[];
  };
}

/**
 * Builds a sandbox where install-host-bridge.sh runs start to finish. The
 * script's absolute host paths are rewritten into a throw-away filesystem
 * root (without spaces, so the script's unquoted uses stay valid) and every
 * mutating command is a shim that logs the call and only touches files below
 * that root. Reusing one fixture across `install()` calls models a re-run
 * against the state the previous run left behind.
 */
function installerFixture({ dataUnderHome = false } = {}): InstallerFixture {
  const { root: repository, script } = copyScript(
    'infrastructure/operations/install-host-bridge.sh',
  );
  const filesystem = mkdtempSync(path.join(tmpdir(), 'squad-host-fs-'));
  fakeFilesystems.push(filesystem);

  const rewritten = readFileSync(script, 'utf8')
    .replaceAll('"/etc/systemd/system"', `"${filesystem}/etc/systemd/system"`)
    .replaceAll(
      '"/usr/local/bin/panel-host-bridge"',
      `"${filesystem}/usr/local/bin/panel-host-bridge"`,
    )
    .replaceAll(
      '"/usr/local/lib/panel-host-bridge/deploy"',
      `"${filesystem}/usr/local/lib/panel-host-bridge/deploy"`,
    )
    .replaceAll('/var/lib/squad-panel', `${filesystem}/var/lib/squad-panel`)
    .replaceAll('/run/panel-host-bridge.sock', `${filesystem}/run/panel-host-bridge.sock`)
    .replaceAll(
      '"/etc/tmpfiles.d/panel-host-bridge.conf"',
      `"${filesystem}/etc/tmpfiles.d/panel-host-bridge.conf"`,
    );
  // The fixture lives under /tmp; this makes the /home branch of the drop-in apply to it.
  const installer = dataUnderHome
    ? rewritten.replace('/home/* | /root/*) DATA_UNDER_HOME=1', '/*) DATA_UNDER_HOME=1')
    : rewritten;
  writeFileSync(script, installer, { mode: 0o755 });
  mkdirSync(path.join(filesystem, 'var/lib'), { recursive: true });

  const deploy = path.join(repository, 'apps/bridge/deploy');
  mkdirSync(deploy, { recursive: true });
  writeFileSync(path.join(deploy, 'panel-host-bridge.service'), '[Service]\nExecStart=/bin/true\n');
  writeFileSync(path.join(deploy, 'panel-host-bridge.socket'), '[Socket]\n');
  writeFileSync(
    path.join(deploy, 'panel-host-bridge@.socket'),
    '[Socket]\nFileDescriptorName=%i\n',
  );
  writeFileSync(path.join(deploy, 'panel-host-bridge.tmpfiles.conf'), 'd /run/panel-host-bridge\n');

  // The checkout files the installer mirrors for the backup RPCs; the env files are each test's.
  mkdirSync(path.join(repository, 'infrastructure/docker'), { recursive: true });
  for (const compose of ['compose.yml', 'compose.base.yml']) {
    writeFileSync(path.join(repository, 'infrastructure/docker', compose), 'services: {}\n');
  }
  for (const script of ['sync-bridge-inputs.sh', 'restore.sh']) {
    copyFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations', script),
      path.join(repository, 'infrastructure/operations', script),
    );
  }

  const binarySource = path.join(repository, 'apps/bridge/bin/panel-host-bridge');
  mkdirSync(path.dirname(binarySource), { recursive: true });
  executable(binarySource, 'exit 0');

  const shims = shimDirectory();
  executable(
    path.join(shims, 'grep'),
    `if [[ "\${1:-}" == '-qE' && "\${3:-}" == /etc/os-release ]]; then exit 0; fi; exec /usr/bin/grep "$@"`,
  );
  // The host's groups: panel is 1234, systemd-journal is 999 unless
  // NO_JOURNAL_GROUP makes it missing.
  executable(
    path.join(shims, 'getent'),
    [
      'case "$*" in',
      "  'group panel') printf 'panel:x:1234:\\n' ;;",
      `  'group systemd-journal') [[ -z "\${NO_JOURNAL_GROUP:-}" ]] || exit 2; printf 'systemd-journal:x:999:\\n' ;;`,
      '  *) exit 2 ;;',
      'esac',
    ].join('\n'),
  );
  loggingShim(
    shims,
    'id',
    [
      'case "$*" in',
      "  '-u squad') printf '1001\\n' ;;",
      "  '-nG '*) printf 'users\\n' ;;",
      "  *) printf '0\\n' ;;",
      'esac',
    ].join('\n'),
  );
  // install and mkdir really act, but only below the fake filesystem root or
  // the repository copy, so a re-run sees what the previous run installed.
  loggingShim(
    shims,
    'install',
    [
      'destination="${*: -1}"; source="${*: -2:1}"',
      `if [[ "$1" == -d && "$destination" == "${filesystem}"/* ]]; then /bin/mkdir -p "$destination"; exit 0; fi`,
      `if [[ "$destination" == "${filesystem}"/* ]]; then`,
      '  if [[ -d "$destination" || "$destination" == */ ]]; then destination="${destination%/}/$(basename "$source")"; fi',
      '  /bin/mkdir -p "$(dirname "$destination")" && /bin/cp "$source" "$destination"',
      'fi',
    ].join('\n'),
  );
  loggingShim(
    shims,
    'mkdir',
    `for argument in "$@"; do if [[ "$argument" == "${filesystem}"/* || "$argument" == "${repository}"/* ]]; then /bin/mkdir -p "$argument"; fi; done`,
  );
  for (const command of [
    'chown',
    'chgrp',
    'chmod',
    'ln',
    'rm',
    'make',
    'go',
    'systemd-tmpfiles',
    'groupadd',
    'useradd',
    'usermod',
    'docker',
  ]) {
    loggingShim(shims, command);
  }

  // systemctl succeeds at everything and reports every unit active, unless
  // FAKE_SYSTEMD_STATE names a directory: then a unit is active while a file
  // of its name exists there, and, like systemd, starting a role socket
  // (start, or enable --now) while the bridge service runs fails ("Socket
  // service ... already active").
  loggingShim(
    shims,
    'systemctl',
    [
      'state="${FAKE_SYSTEMD_STATE:-}"',
      '[[ -n "$state" ]] || exit 0',
      'starting=()',
      'case "$1" in',
      '  is-active) [[ -e "$state/${*: -1}" ]]; exit $? ;;',
      '  stop) for unit in "${@:2}"; do /bin/rm -f "$state/$unit"; done ;;',
      '  start) starting=("${@:2}") ;;',
      '  enable) if [[ "$2" == --now ]]; then starting=("${@:3}"); fi ;;',
      'esac',
      'for unit in "${starting[@]}"; do',
      '  if [[ "$unit" == panel-host-bridge@*.socket && -e "$state/panel-host-bridge.service" ]]; then',
      `    printf 'Socket service panel-host-bridge.service already active, refusing.\\n' >&2; exit 1`,
      '  fi',
      '  : > "$state/$unit"',
      'done',
    ].join('\n'),
  );

  return {
    repository,
    binarySource,
    installedTmpfiles: path.join(filesystem, 'etc/tmpfiles.d/panel-host-bridge.conf'),
    installedDropIn: path.join(
      filesystem,
      'etc/systemd/system/panel-host-bridge.service.d/install.conf',
    ),
    mirror: path.join(filesystem, 'usr/local/lib/panel-host-bridge/deploy'),
    install({ sudoUser = '', env = {} } = {}) {
      const log = path.join(repository, 'commands.log');
      writeFileSync(log, '');
      const result = run('/bin/bash', [script], {
        env: { OPS_LOG: log, PATH: `${shims}:/usr/bin:/bin`, SUDO_USER: sudoUser, ...env },
      });
      return { status: result.status, stderr: result.stderr, commands: logLines(log) };
    },
  };
}

describe('install-host-bridge restart decision', () => {
  it('restarts the bridge on a first install, when binary and units are new', () => {
    const { install } = installerFixture();
    const { status, stderr, commands } = install();
    assert.equal(status, 0, stderr);
    assert.ok(commands.includes(TRY_RESTART), commands.join('\n'));
  });

  it('does not restart the bridge when the binary and every unit are unchanged', () => {
    const { install } = installerFixture();
    assert.equal(install().status, 0);
    const { status, stderr, commands } = install();
    assert.equal(status, 0, stderr);
    assert.ok(!commands.includes(TRY_RESTART), commands.join('\n'));
    assert.ok(commands.includes('systemctl|start|panel-host-bridge.socket'));
  });

  it('restarts the bridge when only the unit file changed', () => {
    const { install, repository } = installerFixture();
    assert.equal(install().status, 0);
    writeFileSync(
      path.join(repository, 'apps/bridge/deploy/panel-host-bridge.service'),
      '[Service]\nExecStart=/bin/true\nCapabilityBoundingSet=CAP_CHOWN\n',
    );
    const { status, stderr, commands } = install();
    assert.equal(status, 0, stderr);
    assert.ok(commands.includes(TRY_RESTART), commands.join('\n'));
  });

  it('restarts the bridge when only the drop-in content changed', () => {
    const { install, installedDropIn } = installerFixture();
    assert.equal(install().status, 0);
    appendFileSync(installedDropIn, 'Environment=STALE=1\n');
    const { status, stderr, commands } = install();
    assert.equal(status, 0, stderr);
    assert.ok(commands.includes(TRY_RESTART), commands.join('\n'));
  });

  it('restarts the bridge when only the binary changed', () => {
    const { install, binarySource } = installerFixture();
    assert.equal(install().status, 0);
    executable(binarySource, 'printf "new build"; exit 0');
    const { status, stderr, commands } = install();
    assert.equal(status, 0, stderr);
    assert.ok(commands.includes(TRY_RESTART), commands.join('\n'));
  });
});

describe('install-host-bridge role sockets (T09.1)', () => {
  const START_SERVICE = 'systemctl|start|panel-host-bridge.service';
  const STOP_SERVICE = 'systemctl|stop|panel-host-bridge.service';
  const startSocket = (role: string) => `systemctl|start|panel-host-bridge@${role}.socket`;

  function systemdState(active: string[]): string {
    const state = mkdtempSync(path.join(tmpdir(), 'squad-systemd-'));
    fakeFilesystems.push(state);
    for (const unit of active) writeFileSync(path.join(state, unit), '');
    return state;
  }

  it('installs the template unit and enables every worker role socket without starting it from enable', () => {
    const fixture = installerFixture();
    const template = path.join(fixture.repository, 'apps/bridge/deploy/panel-host-bridge@.socket');
    const { status, stderr, commands } = fixture.install();
    assert.equal(status, 0, stderr);
    const installed = commands.findIndex(
      (line) =>
        line.startsWith(`install|-m|0644|${template}|`) && line.endsWith('/etc/systemd/system/'),
    );
    const reloaded = commands.indexOf('systemctl|daemon-reload');
    assert.ok(installed >= 0 && installed < reloaded, commands.join('\n'));
    for (const role of WORKER_ROLES) {
      const enabled = commands.indexOf(`systemctl|enable|panel-host-bridge@${role}.socket`);
      assert.ok(enabled > reloaded, `${role}: ${commands.join('\n')}`);
    }
    assert.ok(!commands.some((line) => line.includes('--now')), commands.join('\n'));
  });

  it('stops a running bridge, starts every role socket, then starts the bridge again', () => {
    const fixture = installerFixture();
    const state = systemdState(['panel-host-bridge.socket', 'panel-host-bridge.service']);
    const { status, stderr, commands } = fixture.install({ env: { FAKE_SYSTEMD_STATE: state } });
    assert.equal(status, 0, stderr);
    const stopped = commands.indexOf(STOP_SERVICE);
    const started = commands.lastIndexOf(START_SERVICE);
    assert.ok(stopped >= 0, commands.join('\n'));
    for (const role of WORKER_ROLES) {
      const socket = commands.indexOf(startSocket(role));
      assert.ok(stopped < socket && socket < started, `${role}: ${commands.join('\n')}`);
      assert.ok(existsSync(path.join(state, `panel-host-bridge@${role}.socket`)));
    }
    assert.ok(existsSync(path.join(state, 'panel-host-bridge.service')), 'bridge left stopped');
    assert.ok(!commands.includes(TRY_RESTART), commands.join('\n'));
  });

  it('starts the role sockets and the bridge on a host where the bridge is not running', () => {
    const fixture = installerFixture();
    const state = systemdState([]);
    const { status, stderr, commands } = fixture.install({ env: { FAKE_SYSTEMD_STATE: state } });
    assert.equal(status, 0, stderr);
    // The stop is unconditional (an activating or draining service also refuses the socket
    // start); on a stopped service it is a no-op.
    const stop = commands.indexOf(STOP_SERVICE);
    for (const role of WORKER_ROLES) {
      const start = commands.indexOf(startSocket(role));
      assert.ok(stop >= 0 && stop < start && start < commands.indexOf(START_SERVICE));
    }
  });

  it('leaves listening role sockets alone and keeps the try-restart decision', () => {
    const fixture = installerFixture();
    const active = [
      'panel-host-bridge.socket',
      'panel-host-bridge.service',
      ...WORKER_ROLES.map((role) => `panel-host-bridge@${role}.socket`),
    ];
    const first = fixture.install({ env: { FAKE_SYSTEMD_STATE: systemdState(active) } });
    assert.equal(first.status, 0, first.stderr);
    assert.ok(first.commands.includes(TRY_RESTART), first.commands.join('\n'));
    const again = fixture.install({ env: { FAKE_SYSTEMD_STATE: systemdState(active) } });
    assert.equal(again.status, 0, again.stderr);
    for (const result of [first, again]) {
      assert.ok(
        !result.commands.some(
          (line) => line === STOP_SERVICE || line.startsWith('systemctl|start|panel-host-bridge@'),
        ),
        result.commands.join('\n'),
      );
    }
    assert.ok(!again.commands.includes(TRY_RESTART), again.commands.join('\n'));
  });

  it('installs the template where systemd finds it', () => {
    const fixture = installerFixture();
    const { status, stderr } = fixture.install();
    assert.equal(status, 0, stderr);
    const installed = path.join(
      path.dirname(path.dirname(fixture.installedDropIn)),
      'panel-host-bridge@.socket',
    );
    assert.equal(readFileSync(installed, 'utf8'), '[Socket]\nFileDescriptorName=%i\n');
  });

  for (const [what, file] of [
    ['the role socket template', 'panel-host-bridge@.socket'],
    ['the tmpfiles.d snippet', 'panel-host-bridge.tmpfiles.conf'],
  ] as const) {
    it(`restarts the bridge when only ${what} changed`, () => {
      const fixture = installerFixture();
      assert.equal(fixture.install().status, 0);
      appendFileSync(path.join(fixture.repository, 'apps/bridge/deploy', file), '# changed\n');
      const { status, stderr, commands } = fixture.install();
      assert.equal(status, 0, stderr);
      assert.ok(commands.includes(TRY_RESTART), commands.join('\n'));
    });
  }
});

describe('install-host-bridge backup dump staging permissions', () => {
  it('makes the dump staging directory owner-only on a first install and on every re-run', () => {
    const fixture = installerFixture();
    const expected = `chmod|0700|${path.join(fixture.repository, 'data/backup-dump')}`;
    for (const result of [fixture.install(), fixture.install()]) {
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.commands.includes(expected), result.commands.join('\n'));
    }
  });
});

describe('install-host-bridge unprivileged media and journal access (#157)', () => {
  it('gives the media directory to the panel group, group-writable, on a first install and on every re-run', () => {
    const fixture = installerFixture();
    const media = path.join(fixture.repository, 'data/media');
    for (const result of [fixture.install(), fixture.install()]) {
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.commands.includes(`chgrp|panel|${media}`), result.commands.join('\n'));
      assert.ok(result.commands.includes(`chmod|0770|${media}`), result.commands.join('\n'));
      // Owners stay as they are, so a release running as uid 0 keeps working.
      assert.ok(
        !result.commands.some((line) => line.startsWith('chown|') && line.includes(media)),
        result.commands.join('\n'),
      );
    }
  });

  it("writes the host's systemd-journal GID next to PANEL_GID in .env", () => {
    const fixture = installerFixture();
    const envFile = path.join(fixture.repository, '.env');
    writeFileSync(envFile, 'PANEL_GID=987\nJOURNAL_GID=4\nDATA_DIR=./data\n');
    const { status, stderr } = fixture.install();
    assert.equal(status, 0, stderr);
    const env = readFileSync(envFile, 'utf8');
    assert.match(env, /^PANEL_GID=1234$/m);
    assert.match(env, /^JOURNAL_GID=999$/m);
    assert.equal(env.match(/^JOURNAL_GID=/gm)?.length, 1);
  });

  it('stops before touching the host when there is no systemd-journal group', () => {
    const fixture = installerFixture();
    const { status, stderr, commands } = fixture.install({ env: { NO_JOURNAL_GROUP: '1' } });
    assert.equal(status, 1);
    assert.match(stderr, /group 'systemd-journal' not found/);
    assert.ok(
      !commands.some((line) => line.startsWith('install|') || line.startsWith('useradd|')),
      commands.join('\n'),
    );
  });
});

describe('install-host-bridge compose target of the backup RPCs (#152)', () => {
  const BASE = [
    'Environment=PANEL_COMPOSE_FILE=infrastructure/docker/compose.yml',
    'Environment=PANEL_COMPOSE_ENV_FILES=.env',
  ];
  const STAND = [
    'Environment=PANEL_COMPOSE_FILE=infrastructure/docker/compose.stand.yml',
    'Environment=PANEL_COMPOSE_ENV_FILES=.env.stand,.release.env',
  ];

  function standCheckout(fixture: InstallerFixture): string {
    mkdirSync(path.join(fixture.repository, 'infrastructure/docker'), { recursive: true });
    writeFileSync(path.join(fixture.repository, 'infrastructure/docker/compose.stand.yml'), '');
    const envFile = path.join(fixture.repository, '.env.stand');
    writeFileSync(envFile, 'PANEL_GID=987\nJOURNAL_GID=4\nDATA_DIR=./data\n');
    writeFileSync(path.join(fixture.repository, '.release.env'), 'RELEASE_SHA=one\n');
    return envFile;
  }

  for (const [branch, dataUnderHome] of [
    ['DATA_DIR outside /home', false],
    ['DATA_DIR under /home', true],
  ] as const) {
    it(`writes the compose target of a base install when DATA_DIR is ${branch}`, () => {
      const fixture = installerFixture({ dataUnderHome });
      writeFileSync(path.join(fixture.repository, '.env'), 'PANEL_GID=987\n');
      const { status, stderr } = fixture.install();
      assert.equal(status, 0, stderr);
      const dropIn = readFileSync(fixture.installedDropIn, 'utf8').split('\n');
      assert.ok(
        dropIn.includes(`Environment=PANEL_COMPOSE_DIR=${fixture.mirror}`),
        dropIn.join('\n'),
      );
      for (const line of BASE) assert.ok(dropIn.includes(line), dropIn.join('\n'));
    });

    it(`picks the stand files on a stand checkout when DATA_DIR is ${branch}`, () => {
      const fixture = installerFixture({ dataUnderHome });
      standCheckout(fixture);
      const { status, stderr } = fixture.install();
      assert.equal(status, 0, stderr);
      const dropIn = readFileSync(fixture.installedDropIn, 'utf8').split('\n');
      assert.ok(
        dropIn.includes(`Environment=PANEL_COMPOSE_DIR=${fixture.mirror}`),
        dropIn.join('\n'),
      );
      for (const line of STAND) assert.ok(dropIn.includes(line), dropIn.join('\n'));
    });
  }

  it('syncs DATA_DIR, PANEL_GID and JOURNAL_GID into .env.stand on a stand checkout', () => {
    const fixture = installerFixture();
    const envFile = standCheckout(fixture);
    const { status, stderr } = fixture.install();
    assert.equal(status, 0, stderr);
    const env = readFileSync(envFile, 'utf8');
    assert.match(env, /^PANEL_GID=1234$/m);
    assert.match(env, /^JOURNAL_GID=999$/m);
    assert.match(env, new RegExp(`^DATA_DIR=${path.join(fixture.repository, 'data')}$`, 'm'));
  });

  it('lets PANEL_COMPOSE_FILE and PANEL_COMPOSE_ENV_FILES override the detected layout', () => {
    const fixture = installerFixture();
    standCheckout(fixture);
    const { status, stderr } = fixture.install({
      env: {
        PANEL_COMPOSE_FILE: 'infrastructure/docker/compose.yml',
        PANEL_COMPOSE_ENV_FILES: '.env',
      },
    });
    assert.equal(status, 0, stderr);
    const dropIn = readFileSync(fixture.installedDropIn, 'utf8').split('\n');
    for (const line of BASE) assert.ok(dropIn.includes(line), dropIn.join('\n'));
  });

  it('mirrors the inputs of a stand checkout root-owned before it writes the drop-in', () => {
    const fixture = installerFixture();
    standCheckout(fixture);
    const { status, stderr, commands } = fixture.install();
    assert.equal(status, 0, stderr);
    for (const [relative, mode] of [
      ['.env.stand', '0600'],
      ['.release.env', '0600'],
      ['infrastructure/docker/compose.stand.yml', '0644'],
      ['infrastructure/operations/restore.sh', '0644'],
    ] as const) {
      const source = path.join(fixture.repository, relative);
      const staged = `${path.join(fixture.mirror, relative)}.sync.`;
      for (const call of [`chown|root:root|${staged}`, `chmod|${mode}|${staged}`]) {
        assert.ok(
          commands.some((line) => line.startsWith(call)),
          `${call}: ${commands.join('\n')}`,
        );
      }
      assert.equal(
        readFileSync(path.join(fixture.mirror, relative), 'utf8'),
        readFileSync(source, 'utf8'),
      );
    }
  });

  it('writes the drop-in but leaves the mirror for later when an env file does not exist yet', () => {
    const fixture = installerFixture();
    const { status, stderr } = fixture.install();
    assert.equal(status, 0, stderr);
    assert.match(stderr, /\.env does not exist yet.*sync-bridge-inputs\.sh/);
    assert.equal(existsSync(fixture.mirror), false);
    const dropIn = readFileSync(fixture.installedDropIn, 'utf8').split('\n');
    assert.ok(
      dropIn.includes(`Environment=PANEL_COMPOSE_DIR=${fixture.mirror}`),
      dropIn.join('\n'),
    );
  });

  it('stops before the drop-in when the mirror cannot be built', () => {
    const fixture = installerFixture();
    standCheckout(fixture);
    rmSync(path.join(fixture.repository, 'infrastructure/operations/restore.sh'));
    const { status, stderr } = fixture.install();
    assert.equal(status, 1);
    assert.match(stderr, /infrastructure\/operations\/restore\.sh/);
    assert.equal(existsSync(fixture.installedDropIn), false);
  });

  it('keeps the base layout when .env exists next to .env.stand', () => {
    const fixture = installerFixture();
    standCheckout(fixture);
    writeFileSync(path.join(fixture.repository, '.env'), 'PANEL_GID=987\n');
    const { status, stderr } = fixture.install();
    assert.equal(status, 0, stderr);
    const dropIn = readFileSync(fixture.installedDropIn, 'utf8').split('\n');
    for (const line of BASE) assert.ok(dropIn.includes(line), dropIn.join('\n'));
  });
});

describe('install-host-bridge runtime directories', () => {
  it('installs the tmpfiles.d snippet and applies it on a first install and on every re-run', () => {
    const fixture = installerFixture();
    const snippet = path.join(
      fixture.repository,
      'apps/bridge/deploy/panel-host-bridge.tmpfiles.conf',
    );
    for (const result of [fixture.install(), fixture.install()]) {
      assert.equal(result.status, 0, result.stderr);
      const installed = result.commands.indexOf(
        `install|-m|0644|${snippet}|${fixture.installedTmpfiles}`,
      );
      const applied = result.commands.indexOf(
        `systemd-tmpfiles|--create|${fixture.installedTmpfiles}`,
      );
      assert.ok(installed >= 0, result.commands.join('\n'));
      assert.ok(applied > installed, result.commands.join('\n'));
    }
  });

  it('ships a snippet that keeps the sidecar config root group-writable for the panel group', () => {
    const snippet = readFileSync(
      fileURLToPath(
        new URL('../apps/bridge/deploy/panel-host-bridge.tmpfiles.conf', import.meta.url),
      ),
      'utf8',
    );
    const lines = snippet
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .map((line) => line.trim().split(/\s+/))
      .filter((fields) => fields[1] === '/run/squad-panel/rnsquadjs');
    assert.deepEqual(lines, [['d', '/run/squad-panel/rnsquadjs', '0770', 'root', 'panel', '-']]);
  });
});

describe('install-host-bridge build output ownership', () => {
  function staleBinaryFixture(): InstallerFixture {
    const fixture = installerFixture();
    const sources = path.join(fixture.repository, 'apps/bridge');
    writeFileSync(path.join(sources, 'go.mod'), 'module bridge\n');
    const longAgo = new Date(Date.now() - 3_600_000);
    utimesSync(fixture.binarySource, longAgo, longAgo);
    return fixture;
  }

  it('hands the rebuilt bin directory to the invoking sudo user', () => {
    const fixture = staleBinaryFixture();
    const { status, stderr, commands } = fixture.install({ sudoUser: 'alice' });
    assert.equal(status, 0, stderr);
    assert.ok(commands.includes('make|build'), commands.join('\n'));
    assert.ok(
      commands.includes(`chown|-R|alice:alice|${fixture.repository}/apps/bridge/bin`),
      commands.join('\n'),
    );
  });

  it('leaves the rebuilt bin directory alone when there is no sudo user', () => {
    const fixture = staleBinaryFixture();
    const { status, stderr, commands } = fixture.install();
    assert.equal(status, 0, stderr);
    assert.ok(commands.includes('make|build'), commands.join('\n'));
    assert.deepEqual(
      commands.filter((line) => line.startsWith('chown|-R|')),
      [],
    );
  });

  it('does not chown the bin directory when no rebuild was needed', () => {
    const { install } = installerFixture();
    const { status, stderr, commands } = install({ sudoUser: 'alice' });
    assert.equal(status, 0, stderr);
    assert.ok(!commands.includes('make|build'), commands.join('\n'));
    assert.deepEqual(
      commands.filter((line) => line.startsWith('chown|-R|')),
      [],
    );
  });
});
