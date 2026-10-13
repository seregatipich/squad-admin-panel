import { describe, expect, it } from 'vitest';
import {
  BASE_FILE,
  composeDocument,
  composeServices,
  DEPLOYMENTS,
  environmentOf,
  type Service,
} from './compose-model';

/**
 * `docker/compose.stand.yml` runs the same services as `docker/compose.yml` with prebuilt
 * images, differently named volumes and DNS-01 certificates. Both used to be standalone copies
 * kept in step by hand: `worker-role-expirer` once never ran on the stand, `worker-config-sync`
 * lost an interval setting and `worker-discord` lost the public URL. Now both extend
 * `docker/compose.base.yml`; this test checks that they do, and compares their effective
 * services against each other, listing the differences that are intended. Anything else fails.
 */

const compose = composeServices('docker/compose.yml');
const stand = composeServices('docker/compose.stand.yml');

/** Storage and edge services that differ by design (named volumes, DNS-01 certificates). */
const INFRASTRUCTURE = new Set(['caddy', 'postgres', 'redis']);

/** Keys that must be identical for every service present in both files. */
const SHARED_KEYS = [
  'user',
  'read_only',
  'cap_drop',
  'cap_add',
  'security_opt',
  'tmpfs',
  'mem_limit',
  'cpus',
  'pids_limit',
  'init',
  'restart',
  'stop_grace_period',
  'network_mode',
  'group_add',
  'entrypoint',
] as const;

/** Environment variable names that exist on one side only, per service, on purpose. */
const ENVIRONMENT_ONLY_IN_COMPOSE: Record<string, string[]> = {
  caddy: ['APP_IP', 'TLS_ISSUER'],
};
const ENVIRONMENT_ONLY_IN_STAND: Record<string, string[]> = {
  caddy: ['CADDYFILE_SHA', 'CADDY_PROFILE', 'DUCKDNS_TOKEN', 'SQUADCALC_UPSTREAM'],
};

function workerArgument(service: Service): string | undefined {
  return (service.build as { args?: { WORKER?: string } } | undefined)?.args?.WORKER;
}

describe.each(DEPLOYMENTS)('%s takes its services from the base file', (file) => {
  const base = Object.keys(composeDocument(BASE_FILE).services ?? {}).sort();
  const own = composeDocument(file).services ?? {};

  it('defines every base service, and no other', () => {
    expect(Object.keys(own).sort()).toEqual(base);
  });

  it.each(Object.keys(own))('%s extends the base service of the same name', (name) => {
    expect(own[name]?.extends).toEqual({ file: 'compose.base.yml', service: name });
  });
});

describe('docker/compose.stand.yml against docker/compose.yml', () => {
  it('defines the same services', () => {
    expect([...stand.keys()].sort()).toEqual([...compose.keys()].sort());
  });

  for (const [name, reference] of compose) {
    const standService = stand.get(name);
    if (!standService) continue;
    const worker = workerArgument(reference);

    describe(name, () => {
      it.each(SHARED_KEYS)('has the same %s', (key) => {
        expect(standService[key]).toEqual(reference[key]);
      });

      it('passes the same environment variables', () => {
        const here = Object.keys(environmentOf(reference)).filter(
          (key) => !(ENVIRONMENT_ONLY_IN_COMPOSE[name] ?? []).includes(key),
        );
        const there = Object.keys(environmentOf(standService)).filter(
          (key) =>
            !(ENVIRONMENT_ONLY_IN_STAND[name] ?? []).includes(key) &&
            // The stand runs one shared workers image and picks the worker at start-up.
            !(key === 'WORKER' && worker),
        );
        expect(there.sort()).toEqual(here.sort());
      });

      if (worker) {
        it('starts the same worker from the shared image', () => {
          expect(environmentOf(standService).WORKER).toBe(worker);
        });
      }

      if (!INFRASTRUCTURE.has(name)) {
        it('mounts the same volumes', () => {
          expect(standService.volumes).toEqual(reference.volumes);
        });
      }
    });
  }
});
