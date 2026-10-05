import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Contract for how the stack decides whether the api is fit to take traffic. Caddy's active upstream
 * check must use readiness (`/ready`: Postgres + Redis), tolerate a blip (several consecutive
 * misses before the upstream is dropped), while the docker healthcheck stays on liveness (`/health`)
 * so a brief database outage never restarts the api container.
 */

const REPO_ROOT = resolve(__dirname, '../..');
const read = (file: string) => readFileSync(resolve(REPO_ROOT, file), 'utf-8');

describe.each(['docker/Caddyfile', 'docker/Caddyfile.stand'])('%s api upstream', (file) => {
  const caddyfile = read(file);
  const upstream = caddyfile.slice(caddyfile.indexOf('reverse_proxy api:3000'));
  const directive = (name: string) => upstream.match(new RegExp(`^\\s*${name} (\\S+)$`, 'm'))?.[1];

  it('health-checks /ready, not /health', () => {
    expect(directive('health_uri')).toBe('/ready');
  });

  it('drops the upstream only after several consecutive failed probes', () => {
    expect(Number(directive('health_fails'))).toBeGreaterThanOrEqual(3);
  });

  it('probes often enough to notice recovery but bounds each probe', () => {
    expect(directive('health_interval')).toMatch(/^[1-9]s$|^1\ds$/);
    expect(directive('health_timeout')).toMatch(/^[1-5]s$/);
  });

  it('still answers /ready with 404 to clients', () => {
    expect(caddyfile).toMatch(
      /@internal path \/metrics\* \/ready\*\n\thandle @internal \{\n\t\trespond 404/,
    );
  });
});

describe.each(['docker/compose.yml', 'docker/compose.stand.yml'])('%s api healthcheck', (file) => {
  it('stays on liveness /health so a database blip cannot restart the api', () => {
    const compose = read(file);
    const apiBlock = compose.slice(compose.indexOf('\n  api:\n'));
    const healthcheck = apiBlock.slice(
      apiBlock.indexOf('healthcheck:'),
      apiBlock.indexOf('logging:'),
    );
    const probe = healthcheck.match(/^\s*test: (.+)$/m)?.[1];
    expect(probe).toContain("'http://localhost:3000/health'");
    expect(probe).not.toContain('/ready');
  });
});
