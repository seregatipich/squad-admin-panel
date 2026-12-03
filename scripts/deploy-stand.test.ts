/**
 * infrastructure/operations/deploy-stand.sh against stand-ins for the host's tools: what it
 * demands before touching Docker, what it records, and that a failed release is never recorded.
 * The panel is the web app behind Caddy; garnison-backend (API_URL) is not part of the stack.
 */
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  executable,
  loggingShim,
  logLines,
  plainTemporaryRoot,
  REPOSITORY_ROOT,
  run,
  shimDirectory,
} from './test-helpers/ops.ts';
import { imageRef, RELEASE_SHA } from './test-helpers/stand-release.ts';

const NEXT_SHA = 'c'.repeat(40);
const STAND_ENV = [
  'APP_DOMAIN=stand.example.org',
  'ACME_EMAIL=ops@stand.example.org',
  'DUCKDNS_TOKEN=token',
  'API_URL=https://garnison.example.org',
  '',
].join('\n');

/** Docker, curl and sleep stand-ins; behaviour is chosen per run through environment variables. */
function hostShims(): string {
  const shims = shimDirectory();
  loggingShim(
    shims,
    'docker',
    [
      `if [[ "$*" == 'version --format {{.Server.Version}}' ]]; then echo "\${DOCKER_ENGINE_VERSION-29.7.1}"; exit 0; fi`,
      `if [[ "$1 $2" == 'image inspect' ]]; then [[ "$*" == *"\${DOCKER_MISSING:-@none@}"* ]] && exit 1; exit 0; fi`,
      'case "$*" in',
      `  *'ps -a --format'*)`,
      `    if grep -qF '|up|-d|--remove-orphans' "$OPS_LOG"; then echo "web w2"; else echo "web w1"; fi ;;`,
      `  *'ps --format'*) printf '%s\\n' "\${DOCKER_HEALTH:-web running healthy
caddy running healthy}" ;;`,
      'esac',
      'exit 0',
    ].join('\n'),
  );
  executable(path.join(shims, 'curl'), 'echo "curl $*" >> "$OPS_LOG"; exit "${CURL_EXIT:-0}"');
  executable(path.join(shims, 'sleep'), 'exit 0');
  return shims;
}

function stand(files: Record<string, string> = {}) {
  const root = plainTemporaryRoot('deploy-stand');
  const script = path.join(root, 'infrastructure/operations/deploy-stand.sh');
  for (const directory of [
    'infrastructure/operations',
    'infrastructure/docker',
    'infrastructure/caddy',
  ]) {
    mkdirSync(path.join(root, directory), { recursive: true });
  }
  copyFileSync(path.join(REPOSITORY_ROOT, 'infrastructure/operations/deploy-stand.sh'), script);
  writeFileSync(path.join(root, 'infrastructure/docker/compose.stand.yml'), 'services: {}\n');
  writeFileSync(path.join(root, 'infrastructure/docker/compose.base.yml'), 'services: {}\n');
  writeFileSync(path.join(root, 'infrastructure/caddy/Caddyfile'), ':80 {\n}\n');
  writeFileSync(path.join(root, '.env.stand'), STAND_ENV);
  for (const [name, content] of Object.entries(files))
    writeFileSync(path.join(root, name), content);
  return { root, script, log: path.join(root, 'ops.log') };
}

function deploy(
  context: ReturnType<typeof stand>,
  env: Record<string, string> = {},
  shims = hostShims(),
) {
  const result = run('bash', [context.script], {
    cwd: context.root,
    env: {
      PATH: `${shims}:${process.env.PATH ?? ''}`,
      HOME: context.root,
      OPS_LOG: context.log,
      APP_DIR: context.root,
      RELEASE_SHA,
      WEB_IMAGE: imageRef('web', '1'),
      CADDY_IMAGE: imageRef('caddy', '2'),
      HEALTH_TIMEOUT: '0',
      ...env,
    },
  });
  return { ...result, output: `${result.stdout}${result.stderr}`, calls: logLines(context.log) };
}

const read = (context: ReturnType<typeof stand>, file: string) =>
  readFileSync(path.join(context.root, file), 'utf8');

describe('deploy-stand.sh', () => {
  it('refuses a malformed release commit before any Docker call', () => {
    const context = stand();
    const result = deploy(context, { RELEASE_SHA: 'dev' });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /full 40-character SHA/u);
    assert.deepEqual(result.calls, []);
  });

  it('names a missing image variable', () => {
    const context = stand();
    const result = deploy(context, { WEB_IMAGE: '' });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /WEB_IMAGE is required/u);
  });

  for (const required of ['API_URL', 'DUCKDNS_TOKEN', 'ACME_EMAIL']) {
    it(`refuses a .env.stand without ${required}, before touching Docker`, () => {
      const context = stand({
        '.env.stand': STAND_ENV.replace(new RegExp(`^${required}=.*\\n`, 'm'), ''),
      });
      const result = deploy(context);
      assert.notEqual(result.status, 0);
      assert.match(result.output, new RegExp(`${required} in .* must be set`, 'u'));
      assert.deepEqual(result.calls, []);
    });
  }

  it('refuses an example.com contact address, which Let’s Encrypt rejects', () => {
    const context = stand({
      '.env.stand': STAND_ENV.replace('ops@stand.example.org', 'a@example.com'),
    });
    const result = deploy(context);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /must be a real address/u);
  });

  it('refuses a Docker Engine older than the one start_interval needs', () => {
    const result = deploy(stand(), { DOCKER_ENGINE_VERSION: '24.0.7' });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /Docker Engine 25\+ is required/u);
  });

  it('stops before the stand when an image is not on this host', () => {
    const context = stand();
    const result = deploy(context, { DOCKER_MISSING: imageRef('caddy', '2') });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /is not on this host/u);
    assert.ok(!result.calls.some((call) => call.includes('|up|')));
  });

  it('brings up web and caddy from both env files and records the release', () => {
    const context = stand();
    const result = deploy(context, {}, hostShims());
    assert.equal(result.status, 0, result.output);
    const up = result.calls.find((call) => call.includes('|up|-d|--remove-orphans'));
    assert.ok(up, result.calls.join('\n'));
    assert.match(
      up,
      /--env-file\|\.env\.stand\|--env-file\|\.release\.next\.env\|-f\|infrastructure\/docker\/compose\.stand\.yml/u,
    );
    const release = read(context, '.release.env');
    assert.match(release, new RegExp(`^RELEASE_SHA=${RELEASE_SHA}$`, 'mu'));
    assert.match(release, new RegExp(`^WEB_IMAGE=${imageRef('web', '1')}$`, 'mu'));
    assert.match(release, new RegExp(`^CADDY_IMAGE=${imageRef('caddy', '2')}$`, 'mu'));
    assert.match(release, /^CADDYFILE_SHA=[0-9a-f]{64}$/mu);
    assert.doesNotMatch(release, /API_IMAGE|WORKERS_IMAGE/u);
    assert.ok(result.calls.some((call) => call.includes('https://stand.example.org/health')));
  });

  it('does nothing when the release and its configuration are already running', () => {
    const context = stand();
    const first = deploy(context);
    assert.equal(first.status, 0, first.output);
    const again = deploy(context, {}, hostShims());
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /nothing to do/u);
    assert.ok(!again.calls.slice(first.calls.length).some((call) => call.includes('|up|')));
  });

  it('keeps the previous release in .release.prev.env for a rollback', () => {
    const context = stand();
    assert.equal(deploy(context).status, 0);
    const next = deploy(context, { RELEASE_SHA: NEXT_SHA, WEB_IMAGE: imageRef('web', '3') });
    assert.equal(next.status, 0, next.output);
    assert.match(
      read(context, '.release.prev.env'),
      new RegExp(`^RELEASE_SHA=${RELEASE_SHA}$`, 'mu'),
    );
    assert.match(read(context, '.release.env'), new RegExp(`^RELEASE_SHA=${NEXT_SHA}$`, 'mu'));
  });

  it('does not record a release whose services never became healthy', () => {
    const context = stand();
    assert.equal(deploy(context).status, 0);
    const before = read(context, '.release.env');
    const result = deploy(context, {
      RELEASE_SHA: NEXT_SHA,
      WEB_IMAGE: imageRef('web', '3'),
      DOCKER_HEALTH: 'web running unhealthy\ncaddy running healthy',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /services not healthy/u);
    assert.equal(read(context, '.release.env'), before);
  });

  it('does not record a release whose /health stays down through Caddy', () => {
    const context = stand();
    const result = deploy(context, { CURL_EXIT: '22' });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /did not answer 200 through Caddy/u);
    assert.throws(() => read(context, '.release.env'));
  });
});
