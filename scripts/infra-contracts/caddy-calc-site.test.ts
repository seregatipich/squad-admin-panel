import { describe, expect, it } from 'vitest';
import { caddySite, caddySnippet } from './caddyfile';
import { composeService, environmentOf } from './compose-model';

/**
 * Contract for the `calc.${APP_DOMAIN}` site the stand serves (SquadCalc, proxied to a service
 * that runs on the stand host outside the stack). The site must get its certificate the same way
 * as the panel (DNS-01 through DuckDNS: port 80 is not forwarded), must never reach the panel's
 * own upstreams, and the caddy service must be able to resolve the host alias.
 */

describe('docker/Caddyfile stand calc site', () => {
  const calc = caddySite('stand-sites', 'calc.{$APP_DOMAIN}');
  const panel = caddySite('stand-sites', '{$APP_DOMAIN}');

  it('issues its certificate through DuckDNS DNS-01 like the panel site', () => {
    expect(caddySnippet('duckdns-tls')).toMatch(
      /^\ttls \{\n\t\tdns duckdns \{env\.DUCKDNS_TOKEN\}\n\t\tresolvers 1\.1\.1\.1 8\.8\.8\.8\n\t\}$/m,
    );
    expect(calc).toMatch(/^\t\timport duckdns-tls$/m);
    expect(panel).toMatch(/^\t\timport duckdns-tls$/m);
  });

  it('proxies everything to SQUADCALC_UPSTREAM, defaulting to port 9910 of the host', () => {
    expect(calc).toMatch(
      /^\t\treverse_proxy \{\$SQUADCALC_UPSTREAM:host\.docker\.internal:9910\}$/m,
    );
  });

  it('never reaches the panel upstreams', () => {
    expect(calc).not.toMatch(/api:3000|web:3000|import panel/);
  });

  it('leaves the panel site untouched: the shared panel routes, without SquadCalc', () => {
    expect(panel).toMatch(/^\t\timport panel$/m);
    expect(panel).not.toMatch(/SQUADCALC/);
    expect(caddySnippet('panel')).toMatch(/reverse_proxy api:3000/);
    expect(caddySnippet('panel')).toMatch(/reverse_proxy web:3000/);
    expect(caddySnippet('panel')).not.toMatch(/SQUADCALC/);
  });

  it('is served only on the stand', () => {
    expect(caddySnippet('install-sites')).not.toMatch(/calc\.|SQUADCALC/);
  });
});

describe('docker/compose.stand.yml caddy service', () => {
  const caddy = composeService('docker/compose.stand.yml', 'caddy');

  it('passes SQUADCALC_UPSTREAM with the same default as the Caddyfile', () => {
    expect(environmentOf(caddy).SQUADCALC_UPSTREAM).toBe(
      '${SQUADCALC_UPSTREAM:-host.docker.internal:9910}',
    );
  });

  it('can resolve host.docker.internal', () => {
    expect(caddy.extra_hosts).toEqual(['host.docker.internal:host-gateway']);
  });
});
