import { describe, expect, it } from 'vitest';
import { CADDYFILE, caddyfileSource, caddySite, caddySnippet } from './caddyfile';
import { composeService, environmentOf } from './compose-model';

/**
 * One Caddyfile serves both deployments. CADDY_PROFILE (default `install`)
 * picks the global options and the sites: an install serves APP_DOMAIN and
 * the host IP with TLS_ISSUER's certificates, the stand serves APP_DOMAIN (and
 * SquadCalc) with DuckDNS DNS-01 certificates, which only its Caddy image can
 * answer. A wrong or missing profile would serve the wrong sites.
 */

describe(`${CADDYFILE} profiles`, () => {
  const source = caddyfileSource();

  it('imports the global options and the sites of the selected profile, install by default', () => {
    expect(source).toMatch(/^\timport \{\$CADDY_PROFILE:install\}-global$/m);
    expect(source).toMatch(/^import \{\$CADDY_PROFILE:install\}-sites$/m);
    for (const profile of ['install', 'stand']) {
      expect(() => caddySnippet(`${profile}-global`)).not.toThrow();
      expect(() => caddySnippet(`${profile}-sites`)).not.toThrow();
    }
  });

  it('defines every snippet before the global options block, which can only import a defined one', () => {
    const globalOptions = source.indexOf('\n{\n');
    expect(globalOptions).toBeGreaterThan(-1);
    expect(source.slice(globalOptions).match(/^\([\w-]+\) \{$/m)).toBeNull();
  });

  it('install: certificates from TLS_ISSUER, and APP_DOMAIN for clients without SNI', () => {
    const site = caddySite(
      'install-sites',
      '{$APP_DOMAIN:admin.localhost}, https://{$APP_IP:127.0.0.1}',
    );
    expect(site).toMatch(/^\t\ttls \{\n\t\t\tissuer \{\$TLS_ISSUER:internal\}\n\t\t\}$/m);
    expect(caddySnippet('install-global')).toMatch(
      /^\tdefault_sni \{\$APP_DOMAIN:admin\.localhost\}$/m,
    );
    expect(caddySnippet('install-sites')).not.toMatch(/duckdns/);
  });

  it('stand: no default SNI and no internal issuer', () => {
    expect(caddySnippet('stand-global').trim()).toBe('');
    expect(caddySnippet('stand-sites')).not.toMatch(/issuer|APP_IP/);
  });

  it('docker/compose.stand.yml selects the stand profile; docker/compose.yml keeps the default', () => {
    expect(environmentOf(composeService('docker/compose.stand.yml', 'caddy')).CADDY_PROFILE).toBe(
      'stand',
    );
    expect(
      environmentOf(composeService('docker/compose.yml', 'caddy')).CADDY_PROFILE,
    ).toBeUndefined();
  });

  it('mounts this Caddyfile in both deployments', () => {
    for (const file of ['docker/compose.yml', 'docker/compose.stand.yml']) {
      expect(composeService(file, 'caddy').volumes).toContain(
        './Caddyfile:/etc/caddy/Caddyfile:ro',
      );
    }
  });
});
