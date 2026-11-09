import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  type CommandResult,
  copyScript,
  executable,
  loggingShim,
  logLines,
  plainTemporaryRoot,
  runAsync,
  shimDirectory,
} from './test-helpers/ops.ts';
import { imageRef, RELEASE_SHA } from './test-helpers/stand-release.ts';

const MIRROR = '/usr/local/lib/panel-host-bridge/deploy';
const NEXT_SHA = 'c'.repeat(40);
const STAND_FILES =
  'PANEL_COMPOSE_FILE=infrastructure/docker/compose.stand.yml PANEL_COMPOSE_ENV_FILES=.env.stand,.release.env';

interface Fixture {
  /** The physical path of the stand checkout, as `pwd -P` prints it inside the deploy. */
  checkout: string;
  script: string;
  log: string;
  shims: string;
  unitEnvironment: string;
  env: NodeJS.ProcessEnv;
}

/**
 * A stand checkout with what deploy-stand.sh reads before its first Docker call, and the
 * `.release.env` of an earlier release (RELEASE_SHA=previous). `docker` is a
 * logging shim that copies the release file the deploy is about to record into `.release.env`
 * and answers nothing, so a run ends at the first Docker call after the bridge-unit check (the
 * Compose version) and the next run finds a release that changes nothing. The sync override logs its argument and the
 * RELEASE_SHA the mirror would receive.
 */
function fixture(): Fixture {
  const { root, script } = copyScript('infrastructure/operations/deploy-stand.sh', [
    'write-secrets.sh',
  ]);
  const checkout = realpathSync(root);
  const files: Record<string, string> = {
    '.env.stand': `APP_DOMAIN=stand.example\nACME_EMAIL=ops@stand.example\nDUCKDNS_TOKEN=token\nPANEL_GID=${process.getgid?.() ?? 0}\nPOSTGRES_PASSWORD=pg\nAPP_ENCRYPTION_KEY=key\nSESSION_SECRET=session\n`,
    'infrastructure/docker/compose.stand.yml': 'services: {}\n',
    'infrastructure/docker/compose.base.yml': 'services: {}\n',
    'infrastructure/caddy/Caddyfile': '{$APP_DOMAIN} {}\n',
    'packages/db/drizzle/0000_init.sql': 'CREATE TABLE t ();\n',
    'bridge.tmpfiles': 'd /run/squad-panel/rnsquadjs 0770 root panel -\n',
    '.release.env': 'RELEASE_SHA=previous\n',
  };
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(checkout, relative)), { recursive: true });
    writeFileSync(path.join(checkout, relative), content);
  }
  const log = path.join(checkout, 'commands.log');
  const unitEnvironment = path.join(checkout, 'bridge-unit-environment');
  writeFileSync(unitEnvironment, `Environment=PANEL_COMPOSE_DIR=${MIRROR} ${STAND_FILES}\n`);
  const shims = shimDirectory();
  loggingShim(shims, 'docker', 'cp "$APP_DIR/.release.next.env" "$APP_DIR/.release.env"; exit 1');
  const sync = path.join(shims, 'sync-bridge-inputs');
  executable(
    sync,
    `sha="$(sed -n 's/^RELEASE_SHA=//p' "$1/.release.env" 2>/dev/null)"; printf 'sync|%s|%s\\n' "$*" "\${sha:--}" >> "$OPS_LOG"; exit "\${SYNC_EXIT:-0}"`,
  );
  return {
    checkout,
    script,
    log,
    shims,
    unitEnvironment,
    env: {
      OPS_LOG: log,
      APP_DIR: checkout,
      BACKUP_DIR: path.join(checkout, 'backups'),
      SECRETS_DIR: path.join(plainTemporaryRoot('squad-stand-secrets'), 'secrets'),
      BRIDGE_TMPFILES: path.join(checkout, 'bridge.tmpfiles'),
      BRIDGE_UNIT_ENV: unitEnvironment,
      BRIDGE_INPUTS_SYNC: sync,
      PATH: `${shims}:/usr/bin:/bin`,
      RELEASE_SHA,
      API_IMAGE: imageRef('api', '1'),
      WEB_IMAGE: imageRef('web', '1'),
      WORKERS_IMAGE: imageRef('workers', '1'),
      CADDY_IMAGE: imageRef('caddy', '1'),
    },
  };
}

async function deploy(stand: Fixture, env: NodeJS.ProcessEnv = {}): Promise<CommandResult> {
  writeFileSync(stand.log, '');
  return runAsync('/bin/bash', [stand.script], { env: { ...stand.env, ...env } });
}

/** The run passed the bridge-unit check: the first Docker call (the Compose version) ended it. */
function assertReachedDocker(result: CommandResult): void {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Docker Compose 2\.17\+ is required/);
}

describe('deploy-stand.sh refreshes the bridge mirror of the backup inputs', () => {
  it('syncs the checkout before it checks the bridge unit, which must point at the mirror', async () => {
    const stand = fixture();
    const result = await deploy(stand);
    assertReachedDocker(result);
    assert.doesNotMatch(result.stderr, /points its backup RPCs at/);
    const commands = logLines(stand.log);
    assert.equal(commands[0], `sync|${stand.checkout}|previous`, commands.join('\n'));
    assert.ok(commands[1]?.startsWith('docker|'), commands.join('\n'));
  });

  it('refuses a unit that still points the backup RPCs at the checkout, after the sync ran', async () => {
    const stand = fixture();
    writeFileSync(
      stand.unitEnvironment,
      `Environment="PANEL_COMPOSE_DIR=${stand.checkout}" ${STAND_FILES}\n`,
    );
    const result = await deploy(stand);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`PANEL_COMPOSE_DIR='${stand.checkout}'`));
    assert.match(result.stderr, new RegExp(`this deploy uses '${MIRROR}'`));
    assert.deepEqual(logLines(stand.log), [`sync|${stand.checkout}|previous`]);
  });

  it('fails the deploy, naming the command, when the sync fails, before the unit check and Docker', async () => {
    const stand = fixture();
    writeFileSync(
      stand.unitEnvironment,
      `Environment=PANEL_COMPOSE_DIR=/elsewhere ${STAND_FILES}\n`,
    );
    const result = await deploy(stand, { SYNC_EXIT: '3' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sync-bridge-inputs .* failed/);
    assert.doesNotMatch(result.stderr, /points its backup RPCs at/);
    assert.deepEqual(logLines(stand.log), [`sync|${stand.checkout}|previous`]);
  });

  it('skips the sync before the unit check on a first deploy, which has no .release.env yet', async () => {
    const stand = fixture();
    rmSync(path.join(stand.checkout, '.release.env'));
    const result = await deploy(stand);
    assertReachedDocker(result);
    const commands = logLines(stand.log);
    assert.ok(commands[0]?.startsWith('docker|'), commands.join('\n'));
    assert.ok(!commands.some((line) => line.startsWith('sync|')), commands.join('\n'));
  });

  it('only warns when the sync fails on a host whose bridge unit cannot be read', async () => {
    const stand = fixture();
    rmSync(stand.unitEnvironment);
    const result = await deploy(stand, { SYNC_EXIT: '3' });
    assertReachedDocker(result);
    assert.match(
      result.stderr,
      /sync-bridge-inputs .* failed; no readable panel-host-bridge\.service/,
    );
    assert.match(result.stderr, /cannot read the environment of panel-host-bridge\.service/);
  });

  it('syncs again once the release file is recorded, so the mirror carries the running release', async () => {
    const stand = fixture();
    assertReachedDocker(await deploy(stand));
    const result = await deploy(stand, { RELEASE_SHA: NEXT_SHA });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /nothing to do/);
    assert.deepEqual(logLines(stand.log), [
      `sync|${stand.checkout}|${RELEASE_SHA}`,
      `sync|${stand.checkout}|${NEXT_SHA}`,
    ]);
  });

  it('runs the checkout script through sudo -n by default when not root', async () => {
    const stand = fixture();
    loggingShim(stand.shims, 'sudo', 'exit 0');
    executable(
      path.join(stand.shims, 'id'),
      `if [[ "$*" == -u ]]; then printf '1000\\n'; else exec /usr/bin/id "$@"; fi`,
    );
    const result = await deploy(stand, { BRIDGE_INPUTS_SYNC: '' });
    assertReachedDocker(result);
    const script = `${stand.checkout}/infrastructure/operations/sync-bridge-inputs.sh`;
    assert.equal(logLines(stand.log)[0], `sudo|-n|${script}|${stand.checkout}`);
  });

  it('runs the checkout script directly, without sudo, as root', async () => {
    const stand = fixture();
    loggingShim(stand.shims, 'sudo', 'exit 0');
    executable(
      path.join(stand.shims, 'id'),
      `if [[ "$*" == -u ]]; then printf '0\\n'; else exec /usr/bin/id "$@"; fi`,
    );
    loggingShim(path.join(stand.checkout, 'infrastructure/operations'), 'sync-bridge-inputs.sh');
    const result = await deploy(stand, { BRIDGE_INPUTS_SYNC: '' });
    assertReachedDocker(result);
    const commands = logLines(stand.log);
    assert.equal(commands[0], `sync-bridge-inputs.sh|${stand.checkout}`, commands.join('\n'));
    assert.ok(!commands.some((line) => line.startsWith('sudo|')), commands.join('\n'));
  });
});
