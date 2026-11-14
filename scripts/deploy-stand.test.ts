import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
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
  plainTemporaryRoot,
  REPOSITORY_ROOT,
  runAsync,
  shimDirectory,
} from './test-helpers/ops.ts';
import { IMAGE_REPO, imageRef, RELEASE_SHA } from './test-helpers/stand-release.ts';

const NEXT_SHA = 'c'.repeat(40);
const IMAGES = [
  ['API_IMAGE', 'api'],
  ['WEB_IMAGE', 'web'],
  ['WORKERS_IMAGE', 'workers'],
  ['CADDY_IMAGE', 'caddy'],
] as const;
type ImageKey = (typeof IMAGES)[number][0];

/** The four image variables of a release, each digest filled with `fill` unless overridden. */
function releaseImages(
  fill = '1',
  overrides: Partial<Record<ImageKey, string>> = {},
): Record<ImageKey, string> {
  return Object.fromEntries(
    IMAGES.map(([key, name]) => [key, overrides[key] ?? imageRef(name, fill)]),
  ) as Record<ImageKey, string>;
}

/**
 * Stand-ins for the host's tools. `docker` answers the handful of queries the
 * deploy makes: `compose ps -a` reports DOCKER_IDS_BEFORE until `up -d
 * --remove-orphans` has run and DOCKER_IDS_AFTER afterwards (a changed ID is a
 * recreated container), `compose ps` reports DOCKER_HEALTH, a plain `image
 * inspect` (is it on the host?) fails only for references in DOCKER_MISSING,
 * `image inspect --format` resolves only references in DOCKER_PRESENT, and `image ls <repo>` lists
 * the IDs in DOCKER_REPO_IDS that belong to <repo>. `curl` answers /health with
 * the APP_VERSION the deploy is rolling out, as the recreated api would.
 */
function hostShims(): string {
  const shims = shimDirectory();
  loggingShim(
    shims,
    'docker',
    [
      `last="\${@: -1}"`,
      `if [[ "$*" == 'compose version --short' ]]; then printf '%s\\n' "\${DOCKER_COMPOSE_VERSION-2.29.7}"; exit 0; fi`,
      `if [[ "$*" == 'version --format {{.Server.Version}}' ]]; then printf '%s\\n' "\${DOCKER_ENGINE_VERSION-29.7.1}"; exit 0; fi`,
      `if [[ -n "\${FAIL_DOCKER_MATCH:-}" && "$*" == *"$FAIL_DOCKER_MATCH"* ]]; then exit "\${FAIL_CODE:-41}"; fi`,
      `ids='postgres p1,redis r1,api a1,web w1,caddy c1,worker-rcon k1'`,
      `health='postgres running healthy,redis running healthy,api running healthy,web running healthy,caddy running ,worker-rcon running '`,
      'case "$*" in',
      `  *'ps -a --format'*)`,
      `    if grep -qF '|up|-d|--remove-orphans' "$OPS_LOG"; then ids="\${DOCKER_IDS_AFTER:-$ids}"; else ids="\${DOCKER_IDS_BEFORE:-$ids}"; fi`,
      `    printf '%s\\n' "$ids" | tr ',' '\\n' ;;`,
      `  *'ps --format'*) printf '%s\\n' "\${DOCKER_HEALTH:-$health}" | tr ',' '\\n' ;;`,
      `  *pg_dump*) printf 'PGDMP' ;;`,
      `  *'{{json .Config.Entrypoint}}'*)`,
      `    case ",\${DOCKER_NO_SECRET_FILES:-}," in`,
      `      *",$last,"*) printf ' null\\n' ;;`,
      `      *) case ",\${DOCKER_LOADER_ONLY:-}," in *",$last,"*) printf ' ["/usr/local/bin/load-secrets"]\\n' ;; *) printf 'true null\\n' ;; esac ;;`,
      '    esac ;;',
      `  'image inspect'*)`,
      `    if [[ "$*" != *--format* ]]; then case ",\${DOCKER_MISSING:-}," in *",$last,"*) exit 1 ;; esac; exit 0; fi`,
      `    case ",\${DOCKER_PRESENT:-}," in *",$last,"*) ;; *) exit 1 ;; esac`,
      `    printf 'id:%s\\n' "$last" ;;`,
      `  'image ls'*)`,
      `    for id in \${DOCKER_REPO_IDS//,/ }; do if [[ "$id" == "id:$last"[@:]* ]]; then printf '%s\\n' "$id"; fi; done ;;`,
      'esac',
      'exit 0',
    ].join('\n'),
  );
  loggingShim(shims, 'sleep');
  // The host's systemd-journal group: GETENT_JOURNAL_GID (default 999), or
  // none at all when it is set to the empty string.
  executable(
    path.join(shims, 'getent'),
    [
      `gid="\${GETENT_JOURNAL_GID-999}"`,
      `if [[ "$*" == 'group systemd-journal' && -n "$gid" ]]; then printf 'systemd-journal:x:%s:\\n' "$gid"; exit 0; fi`,
      'exit 2',
    ].join('\n'),
  );
  // CURL_FAIL_TIMES makes the first N probes fail with CURL_EXIT and every
  // later one succeed, modelling caddy finishing its TLS handshake mid-deploy;
  // CURL_EXIT alone fails every probe.
  loggingShim(
    shims,
    'curl',
    [
      `attempts_file="\${OPS_LOG:?}.curl-attempts"`,
      'attempts=$(( $(cat "$attempts_file" 2>/dev/null || echo 0) + 1 ))',
      'printf "%s" "$attempts" > "$attempts_file"',
      `if [[ -n "\${CURL_FAIL_TIMES:-}" ]]; then`,
      `  if [[ "$attempts" -le "$CURL_FAIL_TIMES" ]]; then exit "\${CURL_EXIT:-35}"; fi`,
      `elif [[ -n "\${CURL_EXIT:-}" ]]; then exit "$CURL_EXIT"; fi`,
      `version="\${CURL_VERSION:-$(sed -n 's/^APP_VERSION=//p' "$APP_DIR/.release.next.env" 2>/dev/null)}"`,
      `printf '{"status":"ok","uptime_s":1,"version":"%s"}' "$version"`,
    ].join('\n'),
  );
  // Linux has sha256sum on the test PATH; macOS keeps it in /sbin (14+) or
  // only offers shasum.
  if (!existsSync('/usr/bin/sha256sum') && !existsSync('/bin/sha256sum')) {
    if (existsSync('/sbin/sha256sum')) {
      symlinkSync('/sbin/sha256sum', path.join(shims, 'sha256sum'));
    } else {
      executable(path.join(shims, 'sha256sum'), 'exec /usr/bin/shasum -a 256 "$@"');
    }
  }
  return shims;
}

interface DeployFixture {
  root: string;
  script: string;
  log: string;
  backups: string;
  /** The secrets directory the deploy writes (SECRETS_DIR). */
  secrets: string;
  /** The stand-in for the host bridge's tmpfiles.d snippet (BRIDGE_TMPFILES). */
  tmpfiles: string;
  /** The stand-in for `systemctl show panel-host-bridge -p Environment` (BRIDGE_UNIT_ENV). */
  unitEnvironment: string;
  env: NodeJS.ProcessEnv;
}

/** The panel group of the fixture: the deploying user's own, which it may chgrp to. */
const PANEL_GID = String(process.getgid?.() ?? 0);

/** What `.env.stand` must hold for the deploy to build its secret files from it. */
const STAND_SECRETS = `PANEL_GID=${PANEL_GID}
POSTGRES_PASSWORD=pg-secret-value
APP_ENCRYPTION_KEY=encryption-key-value
SESSION_SECRET=session-secret-value
`;

/** The bridge snippet that keeps the sidecar tree writable for the panel group. */
const CURRENT_TMPFILES = 'd /run/squad-panel/rnsquadjs 0770 root panel -\n';
/** The snippet of a bridge from before: root-only. */
const OLD_TMPFILES = 'd /run/squad-panel/rnsquadjs 0755 root root -\n';

/** What `systemctl show -p Environment` prints for a bridge unit installed for this stand. */
function standUnitEnvironment(): string {
  return `Environment=PANEL_DEPOT_HOST_PATH=/data/depot "PANEL_COMPOSE_DIR=/usr/local/lib/panel-host-bridge/deploy" PANEL_COMPOSE_FILE=infrastructure/docker/compose.stand.yml PANEL_COMPOSE_ENV_FILES=.env.stand,.release.env\n`;
}

/** An app directory with the files the deploy hashes, and host tool shims. */
function deployFixture(): DeployFixture {
  const { root, script } = copyScript('infrastructure/operations/deploy-stand.sh', [
    'write-secrets.sh',
  ]);
  writeFileSync(
    path.join(root, '.env.stand'),
    `SAFE_TEST_VALUE=1\nAPP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=token-value\n${STAND_SECRETS}`,
  );
  mkdirSync(path.join(root, 'infrastructure/docker'), { recursive: true });
  mkdirSync(path.join(root, 'infrastructure/caddy'), { recursive: true });
  writeFileSync(path.join(root, 'infrastructure/docker/compose.stand.yml'), 'services: {}\n');
  writeFileSync(path.join(root, 'infrastructure/docker/compose.base.yml'), 'services: {}\n');
  writeFileSync(path.join(root, 'infrastructure/caddy/Caddyfile'), '{$APP_DOMAIN} {}\n');
  mkdirSync(path.join(root, 'packages/db/drizzle/meta'), { recursive: true });
  writeFileSync(path.join(root, 'packages/db/drizzle/0000_init.sql'), 'CREATE TABLE t ();\n');
  writeFileSync(path.join(root, 'packages/db/drizzle/meta/_journal.json'), '{"entries":[]}\n');
  const log = path.join(root, 'commands.log');
  const backups = path.join(root, 'backups');
  const secrets = path.join(plainTemporaryRoot('squad-stand-secrets'), 'secrets');
  const tmpfiles = path.join(root, 'panel-host-bridge.conf');
  writeFileSync(tmpfiles, CURRENT_TMPFILES);
  const unitEnvironment = path.join(root, 'bridge-unit-environment');
  writeFileSync(unitEnvironment, standUnitEnvironment());
  // Stands in for `sudo -n …/sync-bridge-inputs.sh`, so no case reaches a real sudo; it logs
  // nothing, so the command log of every other case stays as it was. The sync itself is
  // covered by deploy-stand-bridge-inputs.test.ts and the real-sync case below.
  const bridgeInputsSync = path.join(root, 'sync-bridge-inputs');
  executable(bridgeInputsSync, 'exit 0');
  return {
    root,
    script,
    log,
    backups,
    secrets,
    tmpfiles,
    unitEnvironment,
    env: {
      OPS_LOG: log,
      APP_DIR: root,
      BACKUP_DIR: backups,
      SECRETS_DIR: secrets,
      BRIDGE_TMPFILES: tmpfiles,
      BRIDGE_UNIT_ENV: unitEnvironment,
      BRIDGE_INPUTS_SYNC: bridgeInputsSync,
      HEALTH_TIMEOUT: '3',
      PATH: `${hostShims()}:/usr/bin:/bin`,
      RELEASE_SHA,
      ...releaseImages(),
    },
  };
}

/** Runs one deploy with a fresh command log, as each deploy is its own SSH session. */
function deploy(
  fixture: DeployFixture,
  env: NodeJS.ProcessEnv = {},
  script = fixture.script,
): Promise<CommandResult> {
  rmSync(fixture.log, { force: true });
  rmSync(`${fixture.log}.curl-attempts`, { force: true });
  return runAsync('/bin/bash', [script], { env: { ...fixture.env, ...env } });
}

function releaseFile(fixture: DeployFixture, name = '.release.env'): Record<string, string> {
  const entries = readFileSync(path.join(fixture.root, name), 'utf8')
    .split('\n')
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]);
  return Object.fromEntries(entries);
}

function dockerCommands(log: string): string[] {
  return logLines(log).filter((line) => line.startsWith('docker|'));
}

const COMPOSE =
  'docker|compose|--env-file|.env.stand|--env-file|.release.next.env|-f|infrastructure/docker/compose.stand.yml';

describe('the stand host release deploy', { concurrency: true }, () => {
  it('fails before Docker when the deployment environment file is absent', async () => {
    const { root, script } = copyScript('infrastructure/operations/deploy-stand.sh');
    const result = await runAsync('/bin/bash', [script], { env: { APP_DIR: root } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\.env\.stand is missing/);
  });

  it('fails before Docker when a file the stand compose file needs is absent', async () => {
    for (const missing of [
      'infrastructure/docker/compose.base.yml',
      'infrastructure/caddy/Caddyfile',
    ]) {
      const fixture = deployFixture();
      rmSync(path.join(fixture.root, missing));
      const result = await deploy(fixture);
      assert.equal(result.status, 1, missing);
      assert.match(result.stderr, new RegExp(`${missing.replaceAll('.', '\\.')} is missing`));
      assert.deepEqual(logLines(fixture.log), [], missing);
    }
  });

  it('refuses a malformed release or image reference before any Docker call', async () => {
    const fixture = deployFixture();
    const cases: Array<[NodeJS.ProcessEnv, RegExp]> = [
      [{ RELEASE_SHA: '' }, /RELEASE_SHA must name the release/],
      [{ RELEASE_SHA: 'bad sha' }, /RELEASE_SHA must name the release/],
      [{ RELEASE_SHA: '-leading-dash' }, /RELEASE_SHA must name the release/],
      [{ API_IMAGE: '' }, /API_IMAGE must be an image reference/],
      [{ WEB_IMAGE: `${IMAGE_REPO}/web` }, /WEB_IMAGE must be an image reference/],
      [{ WORKERS_IMAGE: `${IMAGE_REPO}/workers@sha256:abc` }, /WORKERS_IMAGE must be/],
      [{ CADDY_IMAGE: `$(touch ${fixture.root}/pwned)@sha256:${'1'.repeat(64)}` }, /CADDY_IMAGE/],
      [{ API_IMAGE: `GHCR.IO/x/api@sha256:${'1'.repeat(64)}` }, /API_IMAGE must be/],
    ];
    for (const [env, message] of cases) {
      const result = await deploy(fixture, env);
      assert.equal(result.status, 1, JSON.stringify(env));
      assert.match(result.stderr, message);
      assert.deepEqual(logLines(fixture.log), [], JSON.stringify(env));
    }
    assert.equal(existsSync(path.join(fixture.root, 'pwned')), false);
    assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
  });

  it("refuses to start without the stand's APP_DOMAIN in .env.stand", async () => {
    for (const content of ['SAFE_TEST_VALUE=1\n', 'APP_DOMAIN=stand.example;id\n']) {
      const fixture = deployFixture();
      writeFileSync(path.join(fixture.root, '.env.stand'), content);
      const result = await deploy(fixture);
      assert.equal(result.status, 1, content);
      assert.match(result.stderr, /APP_DOMAIN in .*\.env\.stand must be the stand's host name/);
      assert.deepEqual(logLines(fixture.log), [], content);
    }
  });

  it('generates missing Redis secrets into .env.stand once and never rotates them', async () => {
    const fixture = deployFixture();
    const envFile = path.join(fixture.root, '.env.stand');
    writeFileSync(
      envFile,
      `${STAND_SECRETS}SAFE_TEST_VALUE=1\nREDIS_SIDECAR_PASSWORD=\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=token-value\nAPP_DOMAIN=stand.example`,
    );
    const secrets = () =>
      Object.fromEntries(
        readFileSync(envFile, 'utf8')
          .split('\n')
          .filter((line) => /^REDIS_(SIDECAR_)?PASSWORD=/.test(line))
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
    const env = { DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a2,web w2,caddy c2,worker-rcon k2' };

    const first = await deploy(fixture, env);
    assert.equal(first.status, 0, first.stderr);
    const generated = secrets();
    assert.match(generated.REDIS_PASSWORD ?? '', /^[0-9a-f]{64}$/);
    assert.match(generated.REDIS_SIDECAR_PASSWORD ?? '', /^[0-9a-f]{64}$/);
    assert.notEqual(generated.REDIS_PASSWORD, generated.REDIS_SIDECAR_PASSWORD);
    const lines = readFileSync(envFile, 'utf8').split('\n');
    assert.ok(lines.includes('APP_DOMAIN=stand.example'), 'the last line kept its value');
    assert.equal(lines.filter((line) => line.startsWith('REDIS_SIDECAR_PASSWORD=')).length, 1);

    const second = await deploy(fixture, env);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(secrets(), generated);
    assert.doesNotMatch(second.stdout, /generated REDIS/);
  });

  it('generates the first-owner setup code into .env.stand once and never rotates it', async () => {
    const fixture = deployFixture();
    const envFile = path.join(fixture.root, '.env.stand');
    writeFileSync(
      envFile,
      `${STAND_SECRETS}ACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=token-value\nAPP_DOMAIN=stand.example\nPANEL_SETUP_TOKEN=`,
    );
    const env = { DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a2,web w2,caddy c2,worker-rcon k2' };
    const setupTokens = () =>
      readFileSync(envFile, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('PANEL_SETUP_TOKEN='));

    const first = await deploy(fixture, env);
    assert.equal(first.status, 0, first.stderr);
    assert.match(setupTokens()[0] ?? '', /^PANEL_SETUP_TOKEN=[0-9a-f]{64}$/);
    assert.equal(setupTokens().length, 1);
    assert.match(first.stdout, /generated PANEL_SETUP_TOKEN in \.env\.stand/);

    const generated = setupTokens();
    const second = await deploy(fixture, env);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(setupTokens(), generated);
    assert.doesNotMatch(second.stdout, /generated PANEL_SETUP_TOKEN/);
  });

  it('deploys from a pre-Redis-auth .env.stand without either secret and keeps existing values (#97)', async () => {
    const fixture = deployFixture();
    const envFile = path.join(fixture.root, '.env.stand');
    // An old stand file: neither key present, no trailing newline.
    writeFileSync(
      envFile,
      `${STAND_SECRETS}ACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=token-value\nAPP_DOMAIN=stand.example`,
    );
    const env = { DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a2,web w2,caddy c2,worker-rcon k2' };
    const read = (key: string) =>
      readFileSync(envFile, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith(`${key}=`));

    const first = await deploy(fixture, env);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(read('REDIS_PASSWORD').length, 1);
    assert.equal(read('REDIS_SIDECAR_PASSWORD').length, 1);
    assert.match(read('REDIS_PASSWORD')[0] ?? '', /^REDIS_PASSWORD=[0-9a-f]{64}$/);

    // An operator-chosen password is never replaced, and a repeat deploy changes nothing.
    const before = readFileSync(envFile, 'utf8').replace(
      /^REDIS_PASSWORD=.*$/m,
      'REDIS_PASSWORD=operator-chosen',
    );
    writeFileSync(envFile, before);
    const second = await deploy(fixture, env);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(envFile, 'utf8'), before);
  });

  it("writes the host's systemd-journal GID into .env.stand once and keeps an existing one (#157)", async () => {
    const fixture = deployFixture();
    const envFile = path.join(fixture.root, '.env.stand');
    const journalLines = () =>
      readFileSync(envFile, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('JOURNAL_GID='));

    const first = await deploy(fixture, { GETENT_JOURNAL_GID: '1234' });
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(journalLines(), ['JOURNAL_GID=1234']);

    const operatorChosen = readFileSync(envFile, 'utf8').replace(
      'JOURNAL_GID=1234',
      'JOURNAL_GID=4321',
    );
    writeFileSync(envFile, operatorChosen);
    const second = await deploy(fixture, { GETENT_JOURNAL_GID: '1234' });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(envFile, 'utf8'), operatorChosen);
  });

  it('fills an empty JOURNAL_GID= line instead of adding a second one (#157)', async () => {
    const fixture = deployFixture();
    const envFile = path.join(fixture.root, '.env.stand');
    writeFileSync(
      envFile,
      `${STAND_SECRETS}JOURNAL_GID=\nAPP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=token-value\n`,
    );
    const result = await deploy(fixture, { GETENT_JOURNAL_GID: '77' });
    assert.equal(result.status, 0, result.stderr);
    const lines = readFileSync(envFile, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('JOURNAL_GID='));
    assert.deepEqual(lines, ['JOURNAL_GID=77']);
  });

  it('refuses a host without a systemd-journal group and no JOURNAL_GID, before any Docker call (#157)', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, { GETENT_JOURNAL_GID: '' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no systemd-journal group.*set JOURNAL_GID in .*\.env\.stand/);
    assert.deepEqual(dockerCommands(fixture.log), []);
  });

  it('does not wait for a recreated one-shot service, which `compose ps` no longer lists (#157)', async () => {
    const fixture = deployFixture();
    assert.equal((await deploy(fixture)).status, 0);

    const result = await deploy(fixture, {
      RELEASE_SHA: NEXT_SHA,
      API_IMAGE: imageRef('api', '2'),
      DOCKER_IDS_BEFORE: 'postgres p1,redis r1,api a1,media-permissions m1,web w1',
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a2,media-permissions m2,web w1',
      DOCKER_HEALTH: 'postgres running healthy,redis running healthy,api running healthy',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Recreated: api; waiting/);
    assert.doesNotMatch(result.stderr, /media-permissions/);
  });

  it('refuses to start without a real ACME_EMAIL and a DUCKDNS_TOKEN in .env.stand', async () => {
    const base = 'APP_DOMAIN=stand.example\n';
    const cases: Array<[string, RegExp]> = [
      [`${base}DUCKDNS_TOKEN=t\n`, /ACME_EMAIL in .*\.env\.stand must be set/],
      [`${base}ACME_EMAIL=ops@stand.example\n`, /DUCKDNS_TOKEN in .*\.env\.stand must be set/],
      [
        `${base}ACME_EMAIL=admin@example.com\nDUCKDNS_TOKEN=t\n`,
        /ACME_EMAIL .* must be a real address/,
      ],
    ];
    for (const [content, message] of cases) {
      const fixture = deployFixture();
      writeFileSync(path.join(fixture.root, '.env.stand'), content);
      const result = await deploy(fixture);
      assert.equal(result.status, 1, content);
      assert.match(result.stderr, message);
      assert.deepEqual(logLines(fixture.log), [], content);
    }
  });

  it('refuses a configured backup repository without a restic password, before any Docker call', async () => {
    const stand = 'APP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=t\n';
    for (const backup of [
      'RESTIC_REPOSITORY=/srv/backups\n',
      "RESTIC_REPOSITORY='/srv/backups'\nRESTIC_PASSWORD=\n",
    ]) {
      const fixture = deployFixture();
      writeFileSync(path.join(fixture.root, '.env.stand'), `${stand}${backup}`);
      const result = await deploy(fixture);
      assert.equal(result.status, 1, backup);
      assert.match(
        result.stderr,
        /RESTIC_REPOSITORY is set in .*\.env\.stand but RESTIC_PASSWORD is empty/,
      );
      assert.deepEqual(logLines(fixture.log), [], backup);
    }
  });

  it('deploys with a complete backup configuration and warns, without failing, when none is set', async () => {
    const stand = `APP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=t\n${STAND_SECRETS}`;
    const env = { DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a2,web w2,caddy c2,worker-rcon k2' };

    const configured = deployFixture();
    writeFileSync(
      path.join(configured.root, '.env.stand'),
      `${stand}RESTIC_REPOSITORY=/srv/backups\nRESTIC_PASSWORD=${'a'.repeat(64)}\n`,
    );
    const withBackups = await deploy(configured, env);
    assert.equal(withBackups.status, 0, withBackups.stderr);
    assert.doesNotMatch(withBackups.stderr, /RESTIC_PASSWORD is empty/);

    const unconfigured = deployFixture();
    writeFileSync(path.join(unconfigured.root, '.env.stand'), stand);
    const withoutBackups = await deploy(unconfigured, env);
    assert.equal(withoutBackups.status, 0, withoutBackups.stderr);
    assert.match(
      withoutBackups.stderr,
      /warning: RESTIC_PASSWORD is empty in .*this stand has no backups/,
    );
  });

  // regression (#208): the deploy ran `up` without the backup profile, so Compose never
  // recreated the backup container; it kept a configuration from before the `data` network,
  // could not resolve postgres, and every nightly backup failed for five days.
  it('enables the backup profile on every compose call when a restic password is set, and only then', async () => {
    const stand = `APP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=t\n${STAND_SECRETS}`;
    const env = {
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a2,web w2,caddy c2,worker-rcon k2',
      COMPOSE_PROFILES: 'backup',
    };
    const composeCalls = (fixture: DeployFixture) =>
      dockerCommands(fixture.log).filter((line) => line.startsWith(`${COMPOSE}|`));

    const configured = deployFixture();
    writeFileSync(
      path.join(configured.root, '.env.stand'),
      `${stand}RESTIC_PASSWORD="${'a'.repeat(64)}"\n`,
    );
    const withBackups = await deploy(configured, env);
    assert.equal(withBackups.status, 0, withBackups.stderr);
    assert.ok(
      composeCalls(configured).includes(`${COMPOSE}|--profile|backup|up|-d|--remove-orphans`),
    );
    assert.deepEqual(
      composeCalls(configured).filter((line) => !line.startsWith(`${COMPOSE}|--profile|backup|`)),
      [],
    );

    // COMPOSE_PROFILES in the caller's shell must not switch the profile on behind the check.
    const unconfigured = deployFixture();
    writeFileSync(path.join(unconfigured.root, '.env.stand'), stand);
    const withoutBackups = await deploy(unconfigured, env);
    assert.equal(withoutBackups.status, 0, withoutBackups.stderr);
    assert.ok(composeCalls(unconfigured).includes(`${COMPOSE}|up|-d|--remove-orphans`));
    assert.equal(
      composeCalls(unconfigured).some((line) => line.includes('|--profile|')),
      false,
    );
  });

  it('waits for a recreated backup service to run, not to be healthy, and warns while it is unhealthy', async () => {
    const fixture = deployFixture();
    writeFileSync(
      path.join(fixture.root, '.env.stand'),
      `APP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=t\n${STAND_SECRETS}RESTIC_PASSWORD=${'b'.repeat(64)}\n`,
    );
    const result = await deploy(fixture, {
      DOCKER_IDS_BEFORE: 'postgres p1,redis r1,api a1,web w1,caddy c1,worker-rcon k1,backup b1',
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a1,web w1,caddy c1,worker-rcon k1,backup b2',
      DOCKER_HEALTH: 'postgres running healthy,api running healthy,backup running unhealthy',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Recreated: backup;/);
    assert.match(
      result.stderr,
      /warning: the backup service is running\/unhealthy: no recent snapshot.*BACKUP_STALE/,
    );
    assert.match(result.stdout, /is live/);

    const healthy = deployFixture();
    writeFileSync(
      path.join(healthy.root, '.env.stand'),
      `APP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=t\n${STAND_SECRETS}RESTIC_PASSWORD=${'b'.repeat(64)}\n`,
    );
    const quiet = await deploy(healthy, {
      DOCKER_HEALTH: 'postgres running healthy,api running healthy,backup running healthy',
    });
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.doesNotMatch(quiet.stderr, /the backup service is/);
  });

  it('still fails when a recreated backup service does not run at all', async () => {
    const fixture = deployFixture();
    writeFileSync(
      path.join(fixture.root, '.env.stand'),
      `APP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=t\n${STAND_SECRETS}RESTIC_PASSWORD=${'b'.repeat(64)}\n`,
    );
    const result = await deploy(fixture, {
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a1,web w1,caddy c1,worker-rcon k1,backup b2',
      DOCKER_HEALTH: 'postgres running healthy,api running healthy,backup restarting unhealthy',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not ready after 3s: backup\(restarting\/unhealthy\)/);
  });

  describe('the stand secrets', () => {
    /** The value of KEY in the fixture's .env.stand. */
    function envValue(fixture: DeployFixture, key: string): string {
      const line = readFileSync(path.join(fixture.root, '.env.stand'), 'utf8')
        .split('\n')
        .find((entry) => entry.startsWith(`${key}=`));
      return line?.slice(key.length + 1) ?? '';
    }

    function secret(fixture: DeployFixture, name: string): string {
      return readFileSync(path.join(fixture.secrets, name), 'utf8');
    }

    it('writes one group-readable file per secret into a private directory outside the synced tree', async () => {
      const fixture = deployFixture();
      const result = await deploy(fixture);
      assert.equal(result.status, 0, result.stderr);

      assert.equal(statSync(fixture.secrets).mode & 0o777, 0o700);
      assert.ok(!fixture.secrets.startsWith(fixture.root));
      const dbPassword = envValue(fixture, 'PANEL_DB_PASSWORD');
      const redisPassword = envValue(fixture, 'REDIS_PASSWORD');
      const sidecarPassword = envValue(fixture, 'REDIS_SIDECAR_PASSWORD');
      assert.match(dbPassword, /^[0-9a-f]{64}$/);
      assert.deepEqual(
        Object.fromEntries(
          readdirSync(fixture.secrets).map((name) => [name, secret(fixture, name)]),
        ),
        {
          app_encryption_key: 'encryption-key-value',
          database_owner_url: 'postgres://admin:pg-secret-value@postgres:5432/admin',
          database_url: `postgres://panel_app:${dbPassword}@postgres:5432/admin`,
          database_url_host: `postgres://panel_app:${dbPassword}@127.0.0.1:5432/admin`,
          panel_db_password: dbPassword,
          postgres_password: 'pg-secret-value',
          redis_password: redisPassword,
          redis_sidecar_password: sidecarPassword,
          redis_url: `redis://:${redisPassword}@redis:6379`,
          redis_url_host: `redis://:${redisPassword}@127.0.0.1:6379`,
          session_secret: 'session-secret-value',
          sidecar_redis_url: `redis://rnsquadjs:${sidecarPassword}@127.0.0.1:6379`,
        },
      );
      for (const name of readdirSync(fixture.secrets)) {
        const stats = statSync(path.join(fixture.secrets, name));
        assert.equal(stats.mode & 0o777, 0o640, name);
        assert.equal(String(stats.gid), PANEL_GID, name);
      }

      // The release file names the directory and a hash of the files, never a value.
      const recorded = releaseFile(fixture);
      assert.equal(recorded.PANEL_SECRETS_DIR, fixture.secrets);
      assert.match(recorded.SECRETS_SHA ?? '', /^[0-9a-f]{64}$/);
      assert.doesNotMatch(
        readFileSync(path.join(fixture.root, '.release.env'), 'utf8'),
        /pg-secret/,
      );
    });

    it('leaves an unchanged file in place, rewrites a rotated one and recreates what mounts it', async () => {
      const fixture = deployFixture();
      assert.equal((await deploy(fixture)).status, 0);
      const first = releaseFile(fixture);
      const inode = statSync(path.join(fixture.secrets, 'session_secret')).ino;

      const repeat = await deploy(fixture, { RELEASE_SHA: NEXT_SHA });
      assert.equal(repeat.status, 0, repeat.stderr);
      assert.match(repeat.stdout, /nothing to do/);
      assert.equal(statSync(path.join(fixture.secrets, 'session_secret')).ino, inode);

      const envFile = path.join(fixture.root, '.env.stand');
      writeFileSync(
        envFile,
        readFileSync(envFile, 'utf8').replace('session-secret-value', 'rotated-session-secret'),
      );
      const rotated = await deploy(fixture, { RELEASE_SHA: NEXT_SHA });
      assert.equal(rotated.status, 0, rotated.stderr);
      assert.equal(secret(fixture, 'session_secret'), 'rotated-session-secret');
      assert.notEqual(releaseFile(fixture).SECRETS_SHA, first.SECRETS_SHA);
      assert.ok(dockerCommands(fixture.log).includes(`${COMPOSE}|up|-d|--remove-orphans`));
    });

    it('writes the files through write-secrets.sh, the writer an install uses, not a copy of it (#152)', () => {
      const deployScript = readFileSync(
        path.join(REPOSITORY_ROOT, 'infrastructure/operations/deploy-stand.sh'),
        'utf8',
      );
      assert.match(
        deployScript,
        /infrastructure\/operations\/write-secrets\.sh" "\$APP_DIR\/\$ENV_FILE"/,
      );
      assert.doesNotMatch(deployScript, /write_secret|chgrp/);
      assert.match(
        readFileSync(
          path.join(REPOSITORY_ROOT, 'infrastructure/operations/provision-secrets.sh'),
          'utf8',
        ),
        /infrastructure\/operations\/write-secrets\.sh/,
      );
    });

    it('refuses a missing required secret or a non-numeric PANEL_GID, before any Docker call', async () => {
      const cases: Array<[string, RegExp]> = [
        ['POSTGRES_PASSWORD=\n', /POSTGRES_PASSWORD in .*\.env\.stand must be set/],
        ['APP_ENCRYPTION_KEY=\n', /APP_ENCRYPTION_KEY in .*\.env\.stand must be set/],
        ['SESSION_SECRET=\n', /SESSION_SECRET in .*\.env\.stand must be set/],
        ['PANEL_GID=\n', /PANEL_GID in .*\.env\.stand must be the numeric gid/],
        ['PANEL_GID=panel\n', /PANEL_GID in .*\.env\.stand must be the numeric gid/],
      ];
      for (const [override, message] of cases) {
        const fixture = deployFixture();
        const envFile = path.join(fixture.root, '.env.stand');
        const key = override.slice(0, override.indexOf('='));
        const kept = readFileSync(envFile, 'utf8')
          .split('\n')
          .filter((line) => !line.startsWith(`${key}=`))
          .join('\n');
        writeFileSync(envFile, `${kept}\n${override}`);
        const result = await deploy(fixture);
        assert.equal(result.status, 1, override);
        assert.match(result.stderr, message, override);
        assert.deepEqual(logLines(fixture.log), [], override);
      }
    });

    it('refuses a secrets directory with unusual characters', async () => {
      const fixture = deployFixture();
      const result = await deploy(fixture, { SECRETS_DIR: '/tmp/secrets with space' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /SECRETS_DIR must be an absolute path of plain characters/);
      assert.deepEqual(logLines(fixture.log), []);
    });

    it('stops the deploy when the secret files cannot be given to the panel group', async () => {
      const fixture = deployFixture();
      // A group the deploying user is not in (and which does not exist on most hosts).
      const envFile = path.join(fixture.root, '.env.stand');
      writeFileSync(
        envFile,
        readFileSync(envFile, 'utf8').replace(`PANEL_GID=${PANEL_GID}`, 'PANEL_GID=64999'),
      );
      const result = await deploy(fixture);
      if (process.getuid?.() === 0) return; // root may chgrp to any group
      assert.equal(result.status, 1);
      assert.match(result.stderr, /cannot give .* to group 64999.*panel group/);
      assert.deepEqual(logLines(fixture.log), []);
    });
  });

  describe('the least-privilege database login', () => {
    it('adds PANEL_DB_USER and a generated PANEL_DB_PASSWORD once and keeps operator values', async () => {
      const fixture = deployFixture();
      const envFile = path.join(fixture.root, '.env.stand');
      const lines = (key: string) =>
        readFileSync(envFile, 'utf8')
          .split('\n')
          .filter((line) => line.startsWith(`${key}=`));

      const first = await deploy(fixture);
      assert.equal(first.status, 0, first.stderr);
      assert.deepEqual(lines('PANEL_DB_USER'), ['PANEL_DB_USER=panel_app']);
      assert.match(lines('PANEL_DB_PASSWORD')[0] ?? '', /^PANEL_DB_PASSWORD=[0-9a-f]{64}$/);

      const chosen = readFileSync(envFile, 'utf8')
        .replace('PANEL_DB_USER=panel_app', 'PANEL_DB_USER=operator_login')
        .replace(/^PANEL_DB_PASSWORD=.*$/m, 'PANEL_DB_PASSWORD=operator-chosen-password');
      writeFileSync(envFile, chosen);
      const second = await deploy(fixture);
      assert.equal(second.status, 0, second.stderr);
      assert.equal(readFileSync(envFile, 'utf8'), chosen);
    });

    it('fills empty PANEL_DB_USER= and PANEL_DB_PASSWORD= lines instead of adding second ones', async () => {
      const fixture = deployFixture();
      const envFile = path.join(fixture.root, '.env.stand');
      writeFileSync(
        envFile,
        `${readFileSync(envFile, 'utf8')}PANEL_DB_USER=\nPANEL_DB_PASSWORD=\n`,
      );
      const result = await deploy(fixture);
      assert.equal(result.status, 0, result.stderr);
      const text = readFileSync(envFile, 'utf8');
      assert.equal(text.match(/^PANEL_DB_USER=/gm)?.length, 1);
      assert.equal(text.match(/^PANEL_DB_PASSWORD=/gm)?.length, 1);
      assert.match(text, /^PANEL_DB_USER=panel_app$/m);
    });

    it('runs the migrator, after a backup, when only the login changed, before the services are replaced', async () => {
      const fixture = deployFixture();
      assert.equal((await deploy(fixture)).status, 0);
      const first = releaseFile(fixture);

      const envFile = path.join(fixture.root, '.env.stand');
      writeFileSync(
        envFile,
        readFileSync(envFile, 'utf8').replace(
          /^PANEL_DB_PASSWORD=.*$/m,
          'PANEL_DB_PASSWORD=a-new-login-password',
        ),
      );
      const result = await deploy(fixture, { RELEASE_SHA: NEXT_SHA });
      assert.equal(result.status, 0, result.stderr);
      const commands = dockerCommands(fixture.log);
      const migrate = commands.indexOf(
        `${COMPOSE}|run|--rm|-T|-e|MIGRATE_LOCK_TIMEOUT_MS=10000|migrator`,
      );
      const dump = commands.findIndex((line) => line.includes('|pg_dump|'));
      const up = commands.indexOf(`${COMPOSE}|up|-d|--remove-orphans`);
      assert.ok(dump >= 0 && dump < migrate && migrate < up, commands.join('\n'));
      const recorded = releaseFile(fixture);
      assert.equal(recorded.MIGRATIONS_SHA, first.MIGRATIONS_SHA);
      assert.notEqual(recorded.DB_ROLE_SHA, first.DB_ROLE_SHA);
      assert.equal(readdirSync(fixture.backups).length, 2);
    });

    it('does not migrate again when neither the schema nor the login changed', async () => {
      const fixture = deployFixture();
      assert.equal((await deploy(fixture)).status, 0);
      const envFile = path.join(fixture.root, '.env.stand');
      writeFileSync(envFile, '# edited\n', { flag: 'a' });
      const result = await deploy(fixture, { RELEASE_SHA: NEXT_SHA });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        dockerCommands(fixture.log).some((line) => line.includes('migrator')),
        false,
      );
    });
  });

  describe('the unprivileged api and its permission one-shots', () => {
    it('prepares the media volume and the rnsquadjs tree before any container is touched', async () => {
      const fixture = deployFixture();
      const result = await deploy(fixture);
      assert.equal(result.status, 0, result.stderr);
      const commands = dockerCommands(fixture.log);
      const media = commands.indexOf(`${COMPOSE}|run|--rm|--no-deps|-T|media-permissions`);
      const tree = commands.indexOf(`${COMPOSE}|run|--rm|--no-deps|-T|rnsquadjs-permissions`);
      const firstChange = commands.findIndex((line) => /\|up\||\|pg_dump\||\|migrator$/.test(line));
      assert.ok(media >= 0 && tree > media && firstChange > tree, commands.join('\n'));
    });

    it('stops before recreating anything when a one-shot fails', async () => {
      for (const failing of ['media-permissions', 'rnsquadjs-permissions']) {
        const fixture = deployFixture();
        const result = await deploy(fixture, { FAIL_DOCKER_MATCH: `-T ${failing}` });
        assert.equal(result.status, 1, failing);
        assert.match(result.stderr, new RegExp(`${failing} failed; no container was recreated`));
        const commands = dockerCommands(fixture.log);
        assert.ok(
          commands.some((line) => line.endsWith(`|${failing}`)),
          failing,
        );
        assert.equal(
          commands.some((line) => /\|up\||\|pg_dump\||\|migrator$/.test(line)),
          false,
          failing,
        );
        assert.equal(existsSync(path.join(fixture.root, '.release.env')), false, failing);
      }
    });

    it('refuses a release whose api or workers image cannot read the stand secret files, before any container is touched', async () => {
      for (const image of ['API_IMAGE', 'WORKERS_IMAGE']) {
        const fixture = deployFixture();
        const result = await deploy(fixture, {
          DOCKER_NO_SECRET_FILES: releaseImages()[image as ImageKey],
        });
        assert.equal(result.status, 1, image);
        assert.match(result.stderr, /cannot read the stand's Docker secret files/);
        assert.match(result.stderr, /gh workflow run deploy\.yml --ref dev -f sha=/);
        const commands = dockerCommands(fixture.log);
        assert.equal(
          commands.some((line) => /\|run\||\|up\||\|pg_dump\|/.test(line)),
          false,
          image,
        );
        assert.equal(existsSync(path.join(fixture.root, '.release.env')), false, image);
      }
    });

    it('accepts the previous release, whose images export the secret files through the load-secrets entrypoint', async () => {
      const fixture = deployFixture();
      const result = await deploy(fixture, {
        DOCKER_LOADER_ONLY: [releaseImages().API_IMAGE, releaseImages().WORKERS_IMAGE].join(','),
      });
      assert.equal(result.status, 0, result.stderr);
    });

    it('runs the api as uid 1000 only on a host whose bridge keeps the sidecar tree writable for the panel group', async () => {
      const current = deployFixture();
      const ready = await deploy(current);
      assert.equal(ready.status, 0, ready.stderr);
      assert.equal(releaseFile(current).API_UID, '1000');
      assert.doesNotMatch(ready.stderr, /api stays uid 0/);

      for (const content of [OLD_TMPFILES, null]) {
        const older = deployFixture();
        if (content === null) rmSync(older.tmpfiles);
        else writeFileSync(older.tmpfiles, content);
        const result = await deploy(older);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(releaseFile(older).API_UID, '0');
        assert.match(
          result.stderr,
          /api stays uid 0 until the host runs 'sudo infrastructure\/operations\/install-host-bridge\.sh'/,
        );
      }
    });

    it('switches the api to uid 1000 on the deploy after the host bridge is updated', async () => {
      const fixture = deployFixture();
      writeFileSync(fixture.tmpfiles, OLD_TMPFILES);
      assert.equal((await deploy(fixture)).status, 0);
      assert.equal(releaseFile(fixture).API_UID, '0');

      writeFileSync(fixture.tmpfiles, CURRENT_TMPFILES);
      const result = await deploy(fixture, { RELEASE_SHA: NEXT_SHA });
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /nothing to do/);
      assert.ok(dockerCommands(fixture.log).includes(`${COMPOSE}|up|-d|--remove-orphans`));
      assert.equal(releaseFile(fixture).API_UID, '1000');
    });
  });

  describe('the bridge unit that serves the backup RPCs (#152)', () => {
    it('refuses a unit that still points at the base install files, naming both sets', async () => {
      const fixture = deployFixture();
      writeFileSync(
        fixture.unitEnvironment,
        `Environment="PANEL_COMPOSE_DIR=${realpathSync(fixture.root)}" PANEL_COMPOSE_FILE=infrastructure/docker/compose.yml PANEL_COMPOSE_ENV_FILES=.env\n`,
      );
      const result = await deploy(fixture);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /PANEL_COMPOSE_FILE='infrastructure\/docker\/compose\.yml'/);
      assert.match(result.stderr, /PANEL_COMPOSE_ENV_FILES='\.env'/);
      assert.match(result.stderr, /uses .*compose\.stand\.yml' '\.env\.stand,\.release\.env'/);
      assert.deepEqual(dockerCommands(fixture.log), []);
    });

    it('refuses a unit that names another deploy directory or none at all', async () => {
      for (const directory of ['PANEL_COMPOSE_DIR=/somewhere/else ', '']) {
        const fixture = deployFixture();
        writeFileSync(
          fixture.unitEnvironment,
          `Environment=${directory}PANEL_COMPOSE_FILE=infrastructure/docker/compose.stand.yml PANEL_COMPOSE_ENV_FILES=.env.stand,.release.env\n`,
        );
        const result = await deploy(fixture);
        assert.equal(result.status, 1, directory);
        assert.match(result.stderr, /backup RPCs/);
        assert.deepEqual(dockerCommands(fixture.log), [], directory);
      }
    });

    it('accepts the stand files and does not warn', async () => {
      const fixture = deployFixture();
      const result = await deploy(fixture);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stderr, /backup RPCs|panel-host-bridge\.service/);
    });

    it('deploys a first release through the real sudo -n sync, which mirrors the recorded release', async () => {
      const fixture = deployFixture();
      const operations = path.join(fixture.root, 'infrastructure/operations');
      mkdirSync(operations, { recursive: true });
      for (const script of ['sync-bridge-inputs.sh', 'restore.sh']) {
        copyFileSync(
          path.join(REPOSITORY_ROOT, 'infrastructure/operations', script),
          path.join(operations, script),
        );
        chmodSync(path.join(operations, script), 0o755);
      }
      writeFileSync(
        path.join(fixture.root, 'infrastructure/docker/compose.stand.yml'),
        'services:\n  backup:\n    extends: { file: compose.base.yml, service: backup }\n',
      );
      // Root only in name: sudo drops -n and makes `id -u` answer 0, install -d and chown act
      // without an owner, and the mirror lives in a throw-away directory.
      const root = shimDirectory();
      executable(path.join(root, 'sudo'), '[[ "$1" == -n ]] && shift; FAKE_UID=0 exec "$@"');
      executable(
        path.join(root, 'id'),
        'if [[ "$*" == -u ]]; then printf \'%s\\n\' "${FAKE_UID:-1000}"; else exec /usr/bin/id "$@"; fi',
      );
      executable(
        path.join(root, 'install'),
        '[[ "$1" == -d ]] && exec /bin/mkdir -p "${@: -1}"; exit 64',
      );
      executable(path.join(root, 'chown'), 'exit 0');
      const mirror = path.join(
        plainTemporaryRoot('squad-bridge-mirror'),
        'usr/local/lib/panel-host-bridge/deploy',
      );
      const result = await deploy(fixture, {
        BRIDGE_INPUTS_SYNC: '',
        BRIDGE_INPUTS_DIR: mirror,
        PATH: `${root}:${fixture.env.PATH}`,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(readdirSync(mirror, { recursive: true }).sort(), [
        '.env.stand',
        '.release.env',
        'infrastructure',
        'infrastructure/docker',
        'infrastructure/docker/compose.base.yml',
        'infrastructure/docker/compose.stand.yml',
        'infrastructure/operations',
        'infrastructure/operations/restore.sh',
      ]);
      assert.equal(
        readFileSync(path.join(mirror, '.release.env'), 'utf8'),
        readFileSync(path.join(fixture.root, '.release.env'), 'utf8'),
      );
      assert.equal(statSync(path.join(mirror, '.env.stand')).mode & 0o777, 0o600);
    });

    it('warns instead of failing when the unit cannot be read', async () => {
      const fixture = deployFixture();
      rmSync(fixture.unitEnvironment);
      const result = await deploy(fixture);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /cannot read the environment of panel-host-bridge\.service/);
    });
  });

  it('refuses a Compose too old to merge both env files, before changing anything', async () => {
    for (const version of ['2.16.0', 'v1.29.2', '']) {
      const fixture = deployFixture();
      const result = await deploy(fixture, { DOCKER_COMPOSE_VERSION: version });
      assert.equal(result.status, 1, version);
      assert.match(result.stderr, /Docker Compose 2\.17\+ is required/);
      assert.deepEqual(logLines(fixture.log), ['docker|compose|version|--short']);
      assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
    }
  });

  it('refuses a Docker Engine older than 25, whose Compose rejects start_interval, before changing anything', async () => {
    for (const version of ['24.0.7', '']) {
      const fixture = deployFixture();
      const result = await deploy(fixture, { DOCKER_ENGINE_VERSION: version });
      assert.equal(result.status, 1, version);
      assert.match(result.stderr, /Docker Engine 25\+ is required/);
      assert.deepEqual(logLines(fixture.log), [
        'docker|compose|version|--short',
        'docker|version|--format|{{.Server.Version}}',
      ]);
      assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
    }
  });

  it('first release: checks every image is on the host, backs up and migrates, starts, waits, records', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, {
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a2,web w2,caddy c2,worker-rcon k2',
    });
    assert.equal(result.status, 0, result.stderr);
    const images = releaseImages();
    assert.deepEqual(dockerCommands(fixture.log), [
      'docker|compose|version|--short',
      'docker|version|--format|{{.Server.Version}}',
      ...IMAGES.map(([key]) => `docker|image|inspect|${images[key]}`),
      `docker|image|inspect|--format|{{index .Config.Labels "panel.secret-files"}} {{json .Config.Entrypoint}}|${images.API_IMAGE}`,
      `docker|image|inspect|--format|{{index .Config.Labels "panel.secret-files"}} {{json .Config.Entrypoint}}|${images.WORKERS_IMAGE}`,
      `${COMPOSE}|run|--rm|--no-deps|-T|media-permissions`,
      `${COMPOSE}|run|--rm|--no-deps|-T|rnsquadjs-permissions`,
      `${COMPOSE}|up|-d|postgres`,
      `${COMPOSE}|ps|--format|{{.Service}} {{.State}} {{.Health}}`,
      `${COMPOSE}|exec|-T|postgres|pg_dump|-U|admin|-d|admin|-Fc`,
      `${COMPOSE}|run|--rm|-T|-e|MIGRATE_LOCK_TIMEOUT_MS=10000|migrator`,
      `${COMPOSE}|ps|-a|--format|{{.Service}} {{.ID}}`,
      `${COMPOSE}|up|-d|--remove-orphans`,
      `${COMPOSE}|ps|-a|--format|{{.Service}} {{.ID}}`,
      `${COMPOSE}|ps|--format|{{.Service}} {{.State}} {{.Health}}`,
      `${COMPOSE}|exec|-T|api|wget|-qO-|http://localhost:3000/ready`,
      `${COMPOSE}|ps`,
      ...IMAGES.map(([key]) => `docker|image|inspect|--format|{{.Id}}|${images[key]}`),
      ...IMAGES.map(([, name]) => `docker|image|ls|--quiet|--no-trunc|${IMAGE_REPO}/${name}`),
    ]);
    assert.equal(
      logLines(fixture.log).some((line) => line.includes('|build')),
      false,
    );
    assert.match(result.stdout, /Recreated: api caddy web worker-rcon/);
    assert.match(result.stdout, new RegExp(`${RELEASE_SHA} is live`));

    const recorded = releaseFile(fixture);
    assert.deepEqual(Object.keys(recorded), [
      'RELEASE_SHA',
      'APP_VERSION',
      'API_IMAGE',
      'WEB_IMAGE',
      'WORKERS_IMAGE',
      'CADDY_IMAGE',
      'CADDYFILE_SHA',
      'MIGRATIONS_SHA',
      'COMPOSE_CONFIG_SHA',
      'PANEL_SECRETS_DIR',
      'SECRETS_SHA',
      'DB_ROLE_SHA',
      'API_UID',
    ]);
    assert.equal(recorded.RELEASE_SHA, RELEASE_SHA);
    assert.equal(recorded.APP_VERSION, RELEASE_SHA);
    for (const [key] of IMAGES) assert.equal(recorded[key], images[key]);
    for (const key of [
      'CADDYFILE_SHA',
      'MIGRATIONS_SHA',
      'COMPOSE_CONFIG_SHA',
      'SECRETS_SHA',
      'DB_ROLE_SHA',
    ]) {
      assert.match(recorded[key] ?? '', /^[0-9a-f]{64}$/, key);
    }
    assert.equal(existsSync(path.join(fixture.root, '.release.prev.env')), false);
    assert.equal(existsSync(path.join(fixture.root, '.release.next.env')), false);
    const dumps = readdirSync(fixture.backups);
    assert.equal(dumps.length, 1);
    assert.match(dumps[0] ?? '', /^panel-\d{8}T\d{6}Z-a{12}\.dump$/);
    assert.equal(readFileSync(path.join(fixture.backups, dumps[0] ?? ''), 'utf8'), 'PGDMP');
    // The dump holds the whole database, so only the deploy account reads it.
    assert.equal(statSync(path.join(fixture.backups, dumps[0] ?? '')).mode & 0o777, 0o600);
  });

  it('exits before any Docker call when a release changes no image and no configuration', async () => {
    const fixture = deployFixture();
    assert.equal((await deploy(fixture)).status, 0);
    const first = releaseFile(fixture);

    const result = await deploy(fixture, { RELEASE_SHA: NEXT_SHA });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /changes no image and no configuration: nothing to do/);
    assert.deepEqual(logLines(fixture.log), []);
    // The commit is recorded; the running api keeps reporting its own version.
    assert.deepEqual(releaseFile(fixture), { ...first, RELEASE_SHA: NEXT_SHA });
    assert.equal(existsSync(path.join(fixture.root, '.release.prev.env')), false);
  });

  it('checks and recreates only what changed, keeping APP_VERSION while the api image stays', async () => {
    const fixture = deployFixture();
    assert.equal((await deploy(fixture)).status, 0);
    const first = releaseFile(fixture);
    const webImage = imageRef('web', '2');

    const result = await deploy(fixture, {
      RELEASE_SHA: NEXT_SHA,
      WEB_IMAGE: webImage,
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a1,web w2,caddy c1,worker-rcon k1',
    });
    assert.equal(result.status, 0, result.stderr);
    const commands = dockerCommands(fixture.log);
    assert.deepEqual(
      commands.filter(
        (line) => line.startsWith('docker|image|inspect|') && !line.includes('--format'),
      ),
      [`docker|image|inspect|${webImage}`],
    );
    assert.equal(
      commands.some((line) => /pg_dump|migrator|\|up\|-d\|postgres/.test(line)),
      false,
    );
    assert.equal(commands.filter((line) => line.endsWith('|up|-d|--remove-orphans')).length, 1);
    assert.match(result.stdout, /Recreated: web;/);

    const recorded = releaseFile(fixture);
    assert.equal(recorded.RELEASE_SHA, NEXT_SHA);
    assert.equal(recorded.APP_VERSION, RELEASE_SHA);
    assert.equal(recorded.WEB_IMAGE, webImage);
    assert.deepEqual(releaseFile(fixture, '.release.prev.env'), first);
  });

  it('reports the new commit once the api image changes', async () => {
    const fixture = deployFixture();
    assert.equal((await deploy(fixture)).status, 0);
    const result = await deploy(fixture, {
      RELEASE_SHA: NEXT_SHA,
      API_IMAGE: imageRef('api', '2'),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(releaseFile(fixture).APP_VERSION, NEXT_SHA);
    assert.match(result.stdout, new RegExp(`APP_VERSION=${NEXT_SHA}`));
  });

  it('backs up and migrates before the new containers start, only when drizzle changed', async () => {
    const fixture = deployFixture();
    assert.equal((await deploy(fixture)).status, 0);
    mkdirSync(fixture.backups, { recursive: true });
    for (let day = 1; day <= 6; day += 1) {
      writeFileSync(path.join(fixture.backups, `panel-2020010${day}T000000Z-old.dump`), 'PGDMP');
    }
    writeFileSync(path.join(fixture.root, 'packages/db/drizzle/0001_next.sql'), 'ALTER TABLE t;\n');

    const result = await deploy(fixture, { RELEASE_SHA: NEXT_SHA });
    assert.equal(result.status, 0, result.stderr);
    const commands = dockerCommands(fixture.log);
    const dump = commands.findIndex((line) => line.includes('|pg_dump|'));
    const migrate = commands.indexOf(
      `${COMPOSE}|run|--rm|-T|-e|MIGRATE_LOCK_TIMEOUT_MS=10000|migrator`,
    );
    const up = commands.indexOf(`${COMPOSE}|up|-d|--remove-orphans`);
    assert.ok(dump >= 0 && migrate > dump && up > migrate, commands.join('\n'));
    // The newest five dumps survive: this deploy's, the first deploy's, and
    // the three most recent of the older ones.
    const dumps = readdirSync(fixture.backups).sort();
    assert.equal(dumps.length, 5, dumps.join('\n'));
    assert.deepEqual(dumps.slice(0, 3), [
      'panel-20200104T000000Z-old.dump',
      'panel-20200105T000000Z-old.dump',
      'panel-20200106T000000Z-old.dump',
    ]);
    assert.ok(dumps.some((name) => name.endsWith(`-${NEXT_SHA.slice(0, 12)}.dump`)));
    assert.notEqual(
      releaseFile(fixture).MIGRATIONS_SHA,
      releaseFile(fixture, '.release.prev.env').MIGRATIONS_SHA,
    );
  });

  it('runs the migrator with a lock timeout, 10 s unless MIGRATE_LOCK_TIMEOUT_MS overrides it', async () => {
    for (const [override, expected] of [
      [undefined, '10000'],
      ['45000', '45000'],
      ['0', '0'],
    ] as const) {
      const fixture = deployFixture();
      const result = await deploy(
        fixture,
        override === undefined ? {} : { MIGRATE_LOCK_TIMEOUT_MS: override },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.ok(
        dockerCommands(fixture.log).includes(
          `${COMPOSE}|run|--rm|-T|-e|MIGRATE_LOCK_TIMEOUT_MS=${expected}|migrator`,
        ),
        dockerCommands(fixture.log).join('\n'),
      );
    }
  });

  it('refuses a MIGRATE_LOCK_TIMEOUT_MS that is not a non-negative integer, before any Docker call', async () => {
    for (const value of ['soon', '-5', '1.5', '10s']) {
      const fixture = deployFixture();
      const result = await deploy(fixture, { MIGRATE_LOCK_TIMEOUT_MS: value });
      assert.equal(result.status, 1, value);
      assert.match(result.stderr, /MIGRATE_LOCK_TIMEOUT_MS must be a non-negative integer/);
      assert.deepEqual(logLines(fixture.log), [], value);
    }
  });

  it('stops before any app container is replaced when a migration fails', async () => {
    const fixture = deployFixture();
    assert.equal((await deploy(fixture)).status, 0);
    const running = readFileSync(path.join(fixture.root, '.release.env'), 'utf8');
    writeFileSync(path.join(fixture.root, 'packages/db/drizzle/0001_next.sql'), 'ALTER TABLE t;\n');

    const result = await deploy(fixture, {
      RELEASE_SHA: NEXT_SHA,
      API_IMAGE: imageRef('api', '2'),
      FAIL_DOCKER_MATCH: 'run --rm -T -e MIGRATE_LOCK_TIMEOUT_MS=10000 migrator',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /migrations failed; no app container was recreated \(backup: /);
    const commands = dockerCommands(fixture.log);
    assert.ok(commands.some((line) => line.includes('|pg_dump|')));
    assert.equal(
      commands.some((line) => line.includes('--remove-orphans')),
      false,
    );
    assert.equal(
      logLines(fixture.log).some((line) => line.startsWith('curl|')),
      false,
    );
    assert.equal(readFileSync(path.join(fixture.root, '.release.env'), 'utf8'), running);
    assert.equal(existsSync(path.join(fixture.root, '.release.prev.env')), false);
    assert.equal(existsSync(path.join(fixture.root, '.release.next.env')), false);
  });

  it('does not migrate when the pre-migration backup fails', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, { FAIL_DOCKER_MATCH: 'pg_dump' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /database backup failed; nothing was migrated or recreated/);
    const commands = dockerCommands(fixture.log);
    assert.equal(
      commands.some((line) => line.includes('migrator') || line.includes('--remove-orphans')),
      false,
    );
    assert.deepEqual(readdirSync(fixture.backups), []);
    assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
  });

  it('applies a Caddyfile, compose file or .env.stand edit even when no image changed', async () => {
    for (const edited of [
      'infrastructure/caddy/Caddyfile',
      'infrastructure/docker/compose.stand.yml',
      'infrastructure/docker/compose.base.yml',
      '.env.stand',
    ]) {
      const fixture = deployFixture();
      assert.equal((await deploy(fixture)).status, 0);
      const first = releaseFile(fixture);
      writeFileSync(path.join(fixture.root, edited), '# edited\n', { flag: 'a' });

      const result = await deploy(fixture, { RELEASE_SHA: NEXT_SHA });
      assert.equal(result.status, 0, result.stderr);
      const commands = dockerCommands(fixture.log);
      assert.ok(commands.includes(`${COMPOSE}|up|-d|--remove-orphans`), edited);
      assert.equal(
        commands.some((line) => line.includes('migrator')),
        false,
      );
      const recorded = releaseFile(fixture);
      const hash =
        edited === 'infrastructure/caddy/Caddyfile' ? 'CADDYFILE_SHA' : 'COMPOSE_CONFIG_SHA';
      assert.notEqual(recorded[hash], first[hash], edited);
    }
  });

  it('fails closed when a recreated api is healthy but /ready keeps failing', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, {
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a2,web w1,caddy c1,worker-rcon k1',
      FAIL_DOCKER_MATCH: 'localhost:3000/ready',
      HEALTH_TIMEOUT: '2',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /api \/ready still failing/);
    assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
    assert.equal(
      logLines(fixture.log).some((line) => line.startsWith('curl|')),
      false,
    );
    assert.doesNotMatch(result.stdout, /is live/);
  });

  it('does not probe /ready when the api was not recreated', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, {
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a1,web w2,caddy c1,worker-rcon k1',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      logLines(fixture.log).some((line) => line.includes('/ready')),
      false,
    );
  });

  it('fails closed when a recreated service never becomes ready, keeping the recorded release', async () => {
    const fixture = deployFixture();
    assert.equal((await deploy(fixture)).status, 0);
    const running = readFileSync(path.join(fixture.root, '.release.env'), 'utf8');

    const result = await deploy(fixture, {
      RELEASE_SHA: NEXT_SHA,
      WEB_IMAGE: imageRef('web', '2'),
      DOCKER_IDS_AFTER: 'postgres p1,redis r1,api a1,web w2,caddy c1,worker-rcon k1',
      DOCKER_HEALTH: 'api running healthy,web running starting',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not ready after 3s: web\(running\/starting\)/);
    // HEALTH_TIMEOUT=3 seconds, polled every half second.
    const sleeps = logLines(fixture.log).filter((line) => line.startsWith('sleep|'));
    assert.equal(sleeps.length, 6);
    assert.ok(sleeps.every((line) => line === 'sleep|0.5'));
    assert.equal(
      logLines(fixture.log).some((line) => line.startsWith('curl|')),
      false,
    );
    assert.doesNotMatch(result.stdout, /is live/);
    assert.equal(readFileSync(path.join(fixture.root, '.release.env'), 'utf8'), running);
    assert.equal(existsSync(path.join(fixture.root, '.release.next.env')), false);
  });

  // regression (#290): the Caddy probe used to be a single-shot `curl -f`. The
  // api-health wait returns as soon as the api container is healthy, but caddy
  // starts in the same `up -d` and needs a moment more to bind 443, so the
  // probe raced the deploy it verifies. Run 31948383567 went red with curl
  // exit 35 (SSL connect error) 140 ms after caddy started, while the stack
  // was healthy and serving https://<APP_DOMAIN>/health with a 200.
  it('retries the Caddy probe while TLS is still coming up, then reports success', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, { CURL_FAIL_TIMES: '3', CURL_EXIT: '35' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /is live/);
    const probes = logLines(fixture.log).filter((line) => line.startsWith('curl|'));
    assert.equal(probes.length, 4, 'expected 3 failed probes then one success');
    assert.ok(probes.every((line) => line.includes('|--resolve|stand.example:443:127.0.0.1|')));
  });

  it('verifies the Caddy certificate instead of trusting whatever answers on 443', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture);
    assert.equal(result.status, 0, result.stderr);
    const probes = logLines(fixture.log).filter((line) => line.startsWith('curl|'));
    assert.ok(probes.length > 0);
    for (const probe of probes) {
      const flags = probe.split('|').slice(1);
      assert.ok(!flags.some((flag) => flag === '--insecure' || /^-[a-zA-Z]*k/.test(flag)), probe);
    }
  });

  it('still fails closed, preserving the curl exit code, when the probe never recovers', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, { CURL_EXIT: '35' });
    assert.equal(result.status, 35);
    assert.match(
      result.stderr,
      /health probe through Caddy failed after 20 attempts \(curl exit 35/,
    );
    assert.doesNotMatch(result.stdout, /is live/);
    const probes = logLines(fixture.log).filter((line) => line.startsWith('curl|'));
    assert.equal(probes.length, 20, 'expected the retry budget to be exhausted');
    assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
  });

  it('fails when /health keeps reporting a version other than the recorded one', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, { CURL_VERSION: 'stale' });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      new RegExp(`expected version ${RELEASE_SHA}, last response: .*"stale"`),
    );
    assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
  });

  it('propagates a failed start without probing or recording the release', async () => {
    const fixture = deployFixture();
    const result = await deploy(fixture, {
      FAIL_DOCKER_MATCH: 'up -d --remove-orphans',
      FAIL_CODE: '47',
    });
    assert.equal(result.status, 47);
    assert.equal(
      logLines(fixture.log).some((line) => line.startsWith('curl|')),
      false,
    );
    assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
    assert.equal(existsSync(path.join(fixture.root, '.release.next.env')), false);
  });

  it('stops before touching any container when a changed image is not on the host', async () => {
    const fixture = deployFixture();
    const images = releaseImages();
    const result = await deploy(fixture, { DOCKER_MISSING: images.WORKERS_IMAGE });
    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /workers image .* is not on this host; redeploy the commit with deploy\.yml/u,
    );
    assert.equal(
      dockerCommands(fixture.log).some((line) => line.includes('|up|') || line.includes('pg_dump')),
      false,
    );
    assert.equal(existsSync(path.join(fixture.root, '.release.env')), false);
  });

  it('removes panel images other than the running and the previous release', async () => {
    const fixture = deployFixture();
    const first = releaseImages('1');
    const second = releaseImages('1', { WEB_IMAGE: imageRef('web', '2') });
    const present = [...Object.values(first), second.WEB_IMAGE].join(',');
    const staleWeb = imageRef('web', '3');
    const staleApi = imageRef('api', '0');
    const repoIds = [...Object.values(first), second.WEB_IMAGE, staleWeb, staleApi]
      .map((reference) => `id:${reference}`)
      .join(',');
    assert.equal((await deploy(fixture, { DOCKER_PRESENT: present })).status, 0);

    const result = await deploy(fixture, {
      ...second,
      RELEASE_SHA: NEXT_SHA,
      DOCKER_PRESENT: present,
      DOCKER_REPO_IDS: repoIds,
    });
    assert.equal(result.status, 0, result.stderr);
    const removed = dockerCommands(fixture.log)
      .filter((line) => line.startsWith('docker|image|rm|'))
      .map((line) => line.split('|').at(-1));
    assert.deepEqual(removed.sort(), [`id:${staleApi}`, `id:${staleWeb}`].sort());
  });
});

describe('the stand host rollback', { concurrency: true }, () => {
  /** A deploy fixture with the real rollback script next to the real deploy script. */
  function rollbackFixture(): DeployFixture & { rollback: string } {
    const fixture = deployFixture();
    const rollback = path.join(fixture.root, 'infrastructure/operations/rollback-stand.sh');
    copyFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/operations/rollback-stand.sh'),
      rollback,
    );
    return { ...fixture, rollback };
  }

  it('redeploys the previous release and swaps the release files, without migrating', async () => {
    const fixture = rollbackFixture();
    assert.equal((await deploy(fixture)).status, 0);
    const first = releaseFile(fixture);
    const second = releaseImages('2');
    assert.equal((await deploy(fixture, { ...second, RELEASE_SHA: NEXT_SHA })).status, 0);
    const current = releaseFile(fixture);
    assert.equal(current.APP_VERSION, NEXT_SHA);

    // deploy-stand.sh keeps the previous release's images, so the rollback finds them.
    const result = await deploy(
      fixture,
      { DOCKER_PRESENT: Object.values(second).join(','), RELEASE_SHA: 'ignored' },
      fixture.rollback,
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Rolling back ${NEXT_SHA} -> ${RELEASE_SHA}`));
    assert.deepEqual(releaseFile(fixture), first);
    assert.deepEqual(releaseFile(fixture, '.release.prev.env'), current);
    const commands = dockerCommands(fixture.log);
    assert.deepEqual(
      commands.filter(
        (line) => line.startsWith('docker|image|inspect|') && !line.includes('--format'),
      ),
      IMAGES.map(([key]) => `docker|image|inspect|${releaseImages('1')[key]}`),
    );
    assert.equal(
      commands.some((line) => line.includes('pg_dump') || line.includes('migrator')),
      false,
    );

    // A second rollback returns to where it started.
    assert.equal((await deploy(fixture, {}, fixture.rollback)).status, 0);
    assert.deepEqual(releaseFile(fixture), current);
  });

  it('refuses without a complete previous release, or onto the running one', async () => {
    const empty = rollbackFixture();
    const none = await deploy(empty, {}, empty.rollback);
    assert.equal(none.status, 1);
    assert.match(none.stderr, /no previous release recorded/);
    assert.deepEqual(logLines(empty.log), []);

    const partial = rollbackFixture();
    writeFileSync(path.join(partial.root, '.release.prev.env'), `RELEASE_SHA=${RELEASE_SHA}\n`);
    const incomplete = await deploy(partial, {}, partial.rollback);
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /records no API_IMAGE/);
    assert.deepEqual(logLines(partial.log), []);

    const same = rollbackFixture();
    assert.equal((await deploy(same)).status, 0);
    copyFileSync(path.join(same.root, '.release.env'), path.join(same.root, '.release.prev.env'));
    const onto = await deploy(same, {}, same.rollback);
    assert.equal(onto.status, 1);
    assert.match(onto.stderr, /already the running release/);
    assert.deepEqual(logLines(same.log), []);
  });

  it('warns instead of silently redeploying a release it just rolled back away from (#76)', async () => {
    const fixture = rollbackFixture();
    assert.equal((await deploy(fixture)).status, 0);
    const second = releaseImages('2');
    assert.equal((await deploy(fixture, { ...second, RELEASE_SHA: NEXT_SHA })).status, 0);

    // Roll back NEXT_SHA -> RELEASE_SHA. deploy-stand.sh's unconditional
    // release-file swap now leaves .release.prev.env holding NEXT_SHA (the
    // release just left), so a follow-up rollback would read it straight
    // back out with no signal that it was ever rolled away from.
    const first = await deploy(
      fixture,
      { DOCKER_PRESENT: Object.values(second).join(',') },
      fixture.rollback,
    );
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(releaseFile(fixture, '.release.bad.env'), { RELEASE_SHA: NEXT_SHA });

    // A second rollback (the documented, tested round trip) targets
    // .release.prev.env, which now holds NEXT_SHA — exactly the release
    // .release.bad.env just recorded. It must still succeed (this round
    // trip is intended), but it must no longer be silent about redeploying
    // a release this script itself rolled away from.
    const second_rollback = await deploy(fixture, {}, fixture.rollback);
    assert.equal(second_rollback.status, 0, second_rollback.stderr);
    assert.match(second_rollback.stderr, /rolled back away from previously/);
    assert.deepEqual(releaseFile(fixture).APP_VERSION, NEXT_SHA);
  });
});
