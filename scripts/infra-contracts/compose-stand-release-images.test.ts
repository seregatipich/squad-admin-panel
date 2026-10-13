import { describe, expect, it } from 'vitest';
import {
  BASE_FILE,
  composeService,
  composeServices,
  environmentOf,
  listOf,
  readRepoFile,
} from './compose-model';

/**
 * docker/compose.stand.yml runs the release images the deploy workflow built on
 * the stand host, through the variables scripts/deploy-stand.sh records in
 * .release.env; it must never build on the host. Checked on the effective
 * services, after `extends` pulled in docker/compose.base.yml.
 */

const STAND = 'docker/compose.stand.yml';
const stand = composeServices(STAND);
const releaseServices = [...stand.keys()].filter(
  (name) => ['migrator', 'api', 'web', 'caddy'].includes(name) || name.startsWith('worker-'),
);
const workers = releaseServices.filter((name) => name.startsWith('worker-'));

/** The .release.env variable naming each release service's image. */
function imageVariable(service: string): string {
  if (service === 'migrator' || service === 'api') return 'API_IMAGE';
  if (service === 'caddy') return 'CADDY_IMAGE';
  if (service.startsWith('worker-')) return 'WORKERS_IMAGE';
  return 'WEB_IMAGE';
}

function healthcheck(service: string): Record<string, unknown> {
  return (composeService(STAND, service).healthcheck ?? {}) as Record<string, unknown>;
}

describe('docker/compose.stand.yml release images', () => {
  it('finds the panel services', () => {
    expect(releaseServices).toEqual(expect.arrayContaining(['migrator', 'api', 'web', 'caddy']));
    expect(workers.length).toBeGreaterThan(10);
  });

  it.each(releaseServices)(
    '%s runs the image recorded for the release and never builds',
    (service) => {
      const variable = imageVariable(service);
      const definition = composeService(STAND, service);
      expect(definition.image).toBe(`\${${variable}:?${variable}_is_required}`);
      // The release image may be pulled when missing; `pull_policy: never` would forbid that.
      expect(definition.pull_policy).toBeUndefined();
      expect(definition.build).toBeUndefined();
    },
  );

  it('never pulls the images the host builds, whose short names would resolve to Docker Hub', () => {
    const hostBuilt = [...stand].filter(([, service]) =>
      listOf(service, 'profiles').includes('images'),
    );
    expect(hostBuilt.map(([service]) => service).sort()).toEqual([
      'depot-init-image',
      'rnsquadjs-image',
      'squad-server-image',
    ]);
    // The backup image (squad-panel/restic) is host-built too.
    for (const service of [...hostBuilt.map(([name]) => name), 'backup']) {
      const definition = composeService(STAND, service);
      expect(definition.pull_policy, service).toBe('never');
      expect(definition.build, `${service} has no build`).toBeDefined();
    }
  });

  it('no longer knows the tag-based image names', () => {
    for (const file of [STAND, BASE_FILE]) {
      expect(readRepoFile(file), file).not.toMatch(
        /PANEL_IMAGE_TAG|image: squad-panel\/(api|web|workers|caddy)/,
      );
    }
  });

  it.each(workers)('%s selects its own worker from the shared image', (service) => {
    expect(environmentOf(composeService(STAND, service)).WORKER).toBe(
      service.slice('worker-'.length),
    );
  });

  it('lists every worker where scripts/smoke-test-images.sh looks for them', () => {
    // smoke-test-images.sh starts each worker of the workers image by these lines.
    const listed = [...readRepoFile(STAND).matchAll(/^ {6}WORKER: ([a-z0-9-]+)$/gm)].map(
      (match) => `worker-${match[1]}`,
    );
    expect(listed.sort()).toEqual([...workers].sort());
    expect(readRepoFile('scripts/smoke-test-images.sh')).toContain(
      "sed -n 's/^      WORKER: \\([a-z0-9-]*\\)$/\\1/p' docker/compose.stand.yml",
    );
  });
});

describe('docker/compose.stand.yml deploy contract', () => {
  it('keeps the migrator out of `up`: the deploy runs it explicitly, after a backup', () => {
    expect(composeService(STAND, 'migrator').profiles).toEqual(['migrate']);
    for (const [service, definition] of stand) {
      expect(
        Object.keys((definition.depends_on ?? {}) as object),
        `${service} still depends on the migrator`,
      ).not.toContain('migrator');
    }
    expect(readRepoFile('scripts/deploy-stand.sh')).toMatch(
      /compose run --rm -T -e MIGRATE_LOCK_TIMEOUT_MS=\S+ migrator/,
    );
  });

  it('reports the recorded release version from the api', () => {
    expect(environmentOf(composeService(STAND, 'api')).APP_VERSION).toBe('${APP_VERSION:-dev}');
  });

  it.each([
    ['api', '15s'],
    ['web', '30s'],
    ['caddy', '30s'],
  ])('%s probes every second while starting and every %s afterwards', (service, interval) => {
    const probe = healthcheck(service);
    expect(probe.interval).toBe(interval);
    expect(probe.start_interval).toBe('1s');
    expect(String(probe.start_period)).toMatch(/^\d+s$/);
  });

  it('probes web with node, the only HTTP client in the web runtime image', () => {
    const test = (healthcheck('web').test ?? []) as string[];
    expect(test).toContain('node');
    expect(test.join(' ')).toMatch(/fetch\('http:\/\/127\.0\.0\.1:3000\/dashboard'/);
    expect(readRepoFile('docker/web.Dockerfile')).not.toMatch(
      /apt-get install[^\n]*\b(wget|curl)\b/,
    );
  });

  it('uses start_interval only because the deploy refuses a Docker Engine older than 25', () => {
    expect(readRepoFile(STAND)).toMatch(/^\s+start_interval:/m);
    expect(readRepoFile(BASE_FILE)).not.toMatch(/^\s+start_interval:/m);
    expect(readRepoFile('scripts/deploy-stand.sh')).toMatch(/Docker Engine 25\+ is required/);
  });

  it('recreates every service whose bind-mounted repository file changes', () => {
    const mounting = [...stand].filter(([, service]) =>
      listOf(service, 'volumes').some((volume) => volume.startsWith('./')),
    );
    expect(mounting.map(([service]) => service)).toEqual(['caddy']);
    const caddy = composeService(STAND, 'caddy');
    expect(environmentOf(caddy).CADDYFILE_SHA).toBe('${CADDYFILE_SHA:-}');
    expect(listOf(caddy, 'volumes')).toContain('./Caddyfile:/etc/caddy/Caddyfile:ro');
    // The hash compose sees is the one the deploy computes from that file.
    const deploy = readRepoFile('scripts/deploy-stand.sh');
    expect(deploy).toMatch(/^CADDYFILE="docker\/Caddyfile"$/m);
    expect(deploy).toMatch(/caddyfile_sha="\$\(sha256sum < "\$CADDYFILE"/);
  });

  it('re-applies the configuration when the stand file or the base file it extends changes', () => {
    const deploy = readRepoFile('scripts/deploy-stand.sh');
    expect(deploy).toMatch(/^COMPOSE_FILE="docker\/compose\.stand\.yml"$/m);
    expect(deploy).toMatch(/^COMPOSE_BASE_FILE="docker\/compose\.base\.yml"$/m);
    expect(deploy).toMatch(
      /compose_config_sha="\$\(cat "\$COMPOSE_FILE" "\$COMPOSE_BASE_FILE" "\$ENV_FILE"/,
    );
    expect(readRepoFile(STAND)).toContain('extends: { file: compose.base.yml,');
  });
});
