import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * `docker/compose.stand.yml` is a standalone copy of `docker/compose.yml` for the stand host:
 * it runs prebuilt images, names its volumes differently and issues certificates through
 * DNS-01. Everything else has to stay the same, and it used to be kept the same by hand:
 * `worker-role-expirer` once never ran on the stand, `worker-config-sync` lost an interval
 * setting and `worker-discord` lost the public URL. This test compares the two files service by
 * service and lists the differences that are intended; anything else fails.
 */
const REPO_ROOT = resolve(__dirname, '../..');

interface Service {
  environment?: Record<string, unknown> | string[];
  build?: { args?: { WORKER?: string } };
  [key: string]: unknown;
}

function services(file: string): Record<string, Service> {
  const document = parse(readFileSync(resolve(REPO_ROOT, file), 'utf8'), { merge: true }) as {
    services: Record<string, Service>;
  };
  return document.services;
}

function environmentOf(service: Service): Record<string, string> {
  const raw = service.environment ?? {};
  if (!Array.isArray(raw))
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, String(v)]));
  return Object.fromEntries(
    raw.map((entry) => {
      const [name = '', ...rest] = entry.split('=');
      return [name, rest.join('=')];
    }),
  );
}

const compose = services('docker/compose.yml');
const stand = services('docker/compose.stand.yml');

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
  caddy: ['CADDYFILE_SHA', 'DUCKDNS_TOKEN', 'SQUADCALC_UPSTREAM'],
};

describe('docker/compose.stand.yml against docker/compose.yml', () => {
  it('defines the same services', () => {
    expect(Object.keys(stand).sort()).toEqual(Object.keys(compose).sort());
  });

  for (const name of Object.keys(compose)) {
    const reference = compose[name] as Service;
    const standService = stand[name];
    if (!standService) continue;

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
            !(key === 'WORKER' && reference.build?.args?.WORKER),
        );
        expect(there.sort()).toEqual(here.sort());
      });

      if (reference.build?.args?.WORKER) {
        it('starts the same worker from the shared image', () => {
          expect(environmentOf(standService).WORKER).toBe(reference.build?.args?.WORKER);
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
