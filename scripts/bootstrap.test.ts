import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  copyScript,
  executable,
  loggingShim,
  logLines,
  REPOSITORY_ROOT,
  run,
  shimDirectory,
} from './test-helpers/ops.ts';

describe('bootstrap and host-bridge preflight boundaries', () => {
  it('bootstrap rejects non-root execution before creating repository state', () => {
    const { root, script } = copyScript('infrastructure/operations/bootstrap.sh');
    const shims = shimDirectory();
    const log = path.join(root, 'commands.log');
    loggingShim(shims, 'id', "printf '1000\\n'; exit 0");
    const result = run('/bin/bash', [script], {
      env: { OPS_LOG: log, PATH: `${shims}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /run as root/);
    assert.deepEqual(logLines(log), ['id|-u']);
    assert.equal(existsSync(path.join(root, '.bootstrap-logs')), false);
    assert.equal(existsSync(path.join(root, '.env')), false);
  });

  it('bootstrap propagates host-bridge installer failure and stops before data and secrets', () => {
    const { root, script } = copyScript('infrastructure/operations/bootstrap.sh');
    executable(
      path.join(root, 'infrastructure/operations/install-host-bridge.sh'),
      "printf 'installer sentinel\\n'; exit 37",
    );
    const shims = shimDirectory();
    const log = path.join(root, 'commands.log');
    loggingShim(shims, 'id', "printf '0\\n'; exit 0");
    loggingShim(
      shims,
      'grep',
      `if [[ "\${1:-}" == '-oE' ]]; then printf 'Ubuntu 24.04\\n'; fi; exit 0`,
    );
    loggingShim(
      shims,
      'docker',
      "if [[ \"$*\" == '--version' ]]; then printf 'Docker version 27.0.0, build test\\n'; elif [[ \"$*\" == 'compose version --short' ]]; then printf '2.30.0\\n'; fi; exit 0",
    );
    loggingShim(shims, 'openssl');
    loggingShim(
      shims,
      'df',
      "if [[ \"$*\" == *'--output=avail'* ]]; then printf 'Avail\\n100G\\n'; else printf 'Mounted\\n/tmp\\n'; fi; exit 0",
    );
    const result = run('/bin/bash', [script], {
      env: { OPS_LOG: log, PATH: `${shims}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 37);
    assert.match(`${result.stdout}\n${result.stderr}`, /install-host-bridge\.sh.*failed/);
    assert.match(result.stderr, /Installation aborted/);
    assert.equal(existsSync(path.join(root, 'data')), false);
    assert.equal(existsSync(path.join(root, '.env')), false);
    assert.match(
      readFileSync(path.join(root, '.bootstrap-logs', '2-install-host-bridge.sh.log'), 'utf8'),
      /installer sentinel/,
    );
  });

  it('install-host-bridge rejects unsupported systems before any mutation', () => {
    const { root, script } = copyScript('infrastructure/operations/install-host-bridge.sh');
    const shims = shimDirectory();
    const log = path.join(root, 'mutations.log');
    executable(path.join(shims, 'grep'), 'exit 1');
    for (const command of ['groupadd', 'useradd', 'mkdir', 'chown', 'install', 'systemctl']) {
      loggingShim(shims, command);
    }
    const result = run('/bin/bash', [script], {
      env: { OPS_LOG: log, PATH: `${shims}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsupported distro/);
    assert.deepEqual(logLines(log), []);
  });

  it('install-host-bridge provisions every bind-mounted data directory, media included', () => {
    const { root, script } = copyScript('infrastructure/operations/install-host-bridge.sh');
    const binary = path.join(root, 'apps/bridge/bin/panel-host-bridge');
    mkdirSync(path.dirname(binary), { recursive: true });
    executable(binary, 'exit 0');
    const shims = shimDirectory();
    const log = path.join(root, 'commands.log');
    executable(
      path.join(shims, 'grep'),
      `if [[ "\${1:-}" == '-qE' ]]; then exit 0; fi; exec /usr/bin/grep "$@"`,
    );
    loggingShim(
      shims,
      'id',
      "if [[ \"$*\" == '-u squad' ]]; then printf '1001\\n'; else printf '0\\n'; fi; exit 0",
    );
    executable(path.join(shims, 'getent'), "printf 'panel:x:1234:\\n'; exit 0");
    // Every host mutation is logged, never performed; the data-tree mkdir is
    // the last step this test needs, so it ends the run there.
    loggingShim(shims, 'mkdir', `if [[ "$*" == *'/data/postgres'* ]]; then exit 44; fi; exit 0`);
    for (const command of ['chown', 'chmod', 'install', 'systemctl', 'systemd-tmpfiles', 'rm']) {
      loggingShim(shims, command);
    }
    const result = run('/bin/bash', [script], {
      env: { OPS_LOG: log, PATH: `${shims}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 44, result.stderr);
    const dataTree = logLines(log).find((line) => line.includes('/data/postgres18'));
    assert.ok(dataTree, 'the data-tree mkdir never ran');
    const created = dataTree.split('|').slice(2);
    for (const subdirectory of [
      'postgres18',
      'redis',
      'caddy-data',
      'caddy-config',
      'backup-repo',
      'backup-dump',
      'depot',
      'media',
    ]) {
      assert.ok(created.includes(path.join(root, 'data', subdirectory)), `missing ${subdirectory}`);
    }
  });

  it('every bind-mounted DATA_DIR path in infrastructure/docker/compose.yml is provisioned, checked and rebuilt', () => {
    const compose = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/docker/compose.yml'),
      'utf8',
    );
    const devices = [...compose.matchAll(/device: '?\$\{DATA_DIR\}\/([a-z0-9-]+)/g)].map(
      (match) => match[1] as string,
    );
    assert.ok(devices.includes('media'), devices.join(','));
    const installer = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations/install-host-bridge.sh'),
      'utf8',
    );
    const bootstrap = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations/bootstrap.sh'),
      'utf8',
    );
    const rebuild = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations/rebuild.sh'),
      'utf8',
    );
    const inventory = bootstrap.match(/^for sub in ([^;]+); do$/m)?.[1]?.split(' ') ?? [];
    const rebuilt = rebuild.match(/^for sub in ([^;]+); do$/m)?.[1]?.split(' ') ?? [];
    for (const device of devices) {
      assert.match(installer, new RegExp(`"\\$\\{DATA_DIR\\}/${device}"`), `installer: ${device}`);
      assert.ok(inventory.includes(device), `bootstrap inventory: ${device}`);
      assert.ok(rebuilt.includes(device), `rebuild: ${device}`);
    }
  });

  it("bootstrap writes the host's systemd-journal GID into a new .env and an existing one (#157)", () => {
    const bootstrap = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations/bootstrap.sh'),
      'utf8',
    );
    const lookups = bootstrap.match(
      /^ {2}JOURNAL_GID=\$\(getent group systemd-journal \| cut -d: -f3\)$/gm,
    );
    assert.equal(lookups?.length, 2, 'one lookup per .env branch');
    assert.match(bootstrap, /^ {2}set_env_key JOURNAL_GID "\$\{JOURNAL_GID\}"$/m);
    const heredoc = bootstrap.slice(bootstrap.indexOf('cat > "${REPO}/.env" <<EOF'));
    assert.match(heredoc.slice(0, heredoc.indexOf('\nEOF\n')), /^JOURNAL_GID=\$\{JOURNAL_GID\}$/m);
  });

  it('bootstrap generates the first-owner setup code for a new .env and an existing one', () => {
    const bootstrap = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations/bootstrap.sh'),
      'utf8',
    );
    assert.match(bootstrap, /^ {2}SETUP_TOKEN=\$\(openssl rand -hex 32\)$/m);
    const heredoc = bootstrap.slice(bootstrap.indexOf('cat > "${REPO}/.env" <<EOF'));
    assert.match(
      heredoc.slice(0, heredoc.indexOf('\nEOF\n')),
      /^PANEL_SETUP_TOKEN=\$\{SETUP_TOKEN\}$/m,
    );
    assert.match(
      bootstrap,
      /^ {2}for key in REDIS_PASSWORD REDIS_SIDECAR_PASSWORD PANEL_SETUP_TOKEN; do$/m,
    );
    assert.match(bootstrap, /step_info "first-login setup code: PANEL_SETUP_TOKEN in /);
  });

  it('bootstrap gives a new .env and an existing one the required least-privilege database login', () => {
    const bootstrap = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations/bootstrap.sh'),
      'utf8',
    );
    const heredoc = bootstrap.slice(bootstrap.indexOf('cat > "${REPO}/.env" <<EOF'));
    const written = heredoc.slice(0, heredoc.indexOf('\nEOF\n'));
    assert.match(written, /^PANEL_DB_USER=panel_app$/m);
    assert.match(written, /^PANEL_DB_PASSWORD=\$\{APP_DB_PW\}$/m);
    assert.match(bootstrap, /^ {2}APP_DB_PW=\$\(openssl rand -hex 32\)$/m);
    // An .env from before the login was required gets both once, never rotated.
    assert.match(
      bootstrap,
      /grep -qE '\^PANEL_DB_USER=\.\+' "\$\{REPO\}\/\.env" \|\| set_env_key PANEL_DB_USER panel_app/,
    );
    assert.match(
      bootstrap,
      /grep -qE '\^PANEL_DB_PASSWORD=\.\+' "\$\{REPO\}\/\.env" \|\| set_env_key PANEL_DB_PASSWORD "\$\(openssl rand -hex 32\)"/,
    );
  });

  it('bootstrap gives a new .env its secrets directory and makes the Docker secrets before the bridge mirror copies .env (#152)', () => {
    const bootstrap = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations/bootstrap.sh'),
      'utf8',
    );
    const heredoc = bootstrap.slice(bootstrap.indexOf('cat > "${REPO}/.env" <<EOF'));
    assert.match(
      heredoc.slice(0, heredoc.indexOf('\nEOF\n')),
      /^PANEL_SECRETS_DIR=\$\{DATA_DIR\}\/secrets$/m,
    );
    const provision = bootstrap.indexOf('infrastructure/operations/provision-secrets.sh');
    const mirror = bootstrap.indexOf('infrastructure/operations/sync-bridge-inputs.sh');
    const build = bootstrap.indexOf('docker compose build');
    assert.ok(provision > 0 && provision < mirror && mirror < build, 'provision, mirror, build');
  });

  it('install-host-bridge stops at the first binary install failure', () => {
    const { root, script } = copyScript('infrastructure/operations/install-host-bridge.sh');
    const binary = path.join(root, 'apps/bridge/bin/panel-host-bridge');
    mkdirSync(path.dirname(binary), { recursive: true });
    executable(binary, 'exit 0');
    const shims = shimDirectory();
    const log = path.join(root, 'commands.log');
    executable(
      path.join(shims, 'grep'),
      `if [[ "\${1:-}" == '-qE' ]]; then exit 0; fi; exec /usr/bin/grep "$@"`,
    );
    loggingShim(
      shims,
      'id',
      "if [[ \"$*\" == '-u squad' ]]; then printf '1001\\n'; else printf '0\\n'; fi; exit 0",
    );
    executable(path.join(shims, 'getent'), "printf 'panel:x:1234:\\n'; exit 0");
    for (const command of ['mkdir', 'chown']) loggingShim(shims, command);
    loggingShim(shims, 'install', 'exit 43');
    loggingShim(shims, 'systemctl');
    const result = run('/bin/bash', [script], {
      env: { OPS_LOG: log, PATH: `${shims}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 43);
    const commands = logLines(log);
    assert.ok(commands.some((line) => line === 'mkdir|-p|/opt/squad-servers'));
    assert.ok(
      commands.some((line) =>
        line.includes(`install|-m|0755|${binary}|/usr/local/bin/panel-host-bridge`),
      ),
    );
    assert.equal(
      commands.some((line) => line.startsWith('systemctl|')),
      false,
    );
  });
});
