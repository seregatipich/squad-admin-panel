/**
 * Structural invariants of the compose files and the Caddyfile that the container runtime would
 * only reveal on the stand: the stack is the web app behind Caddy and nothing else (the backend is
 * garnison-backend, a separate project, reached through API_URL), hardened the same way in every
 * deployment. The files are parsed, not run, so no Docker is needed.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const ROOT = path.resolve(import.meta.dirname, '..');

interface Service {
  image?: string;
  build?: unknown;
  extends?: { file: string; service: string };
  ports?: string[];
  networks?: string[];
  environment?: Record<string, string>;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  read_only?: boolean;
  depends_on?: Record<string, unknown>;
  volumes?: string[];
}
interface Compose {
  name?: string;
  services: Record<string, Service>;
  networks?: Record<string, { internal?: boolean }>;
  volumes?: Record<string, unknown>;
}

function compose(file: string): Compose {
  return parse(readFileSync(path.join(ROOT, 'infrastructure/docker', file), 'utf8'), {
    maxAliasCount: -1,
    merge: true,
  }) as Compose;
}

const BASE = compose('compose.base.yml');
const DEPLOYMENTS = ['compose.yml', 'compose.stand.yml'] as const;

describe('the stack', () => {
  it('is the web app and Caddy, in the shared base and in every deployment', () => {
    assert.deepEqual(Object.keys(BASE.services).sort(), ['caddy', 'web']);
    for (const file of DEPLOYMENTS) {
      assert.deepEqual(Object.keys(compose(file).services).sort(), ['caddy', 'web'], file);
    }
  });

  it('keeps the project name every existing install and the stand run under', () => {
    for (const file of DEPLOYMENTS) assert.equal(compose(file).name, 'squad-admin-panel', file);
  });

  it('extends the base services in every deployment instead of redefining them', () => {
    for (const file of DEPLOYMENTS) {
      for (const [name, service] of Object.entries(compose(file).services)) {
        assert.deepEqual(service.extends, { file: 'compose.base.yml', service: name }, file);
      }
    }
  });

  it('declares the networks and volumes its services use, because extends does not carry them', () => {
    for (const file of DEPLOYMENTS) {
      const definition = compose(file);
      assert.deepEqual(Object.keys(definition.networks ?? {}).sort(), ['app', 'edge'], file);
      assert.equal(definition.networks?.app?.internal, true, file);
      assert.deepEqual(Object.keys(definition.volumes ?? {}).sort(), [
        'caddy_config',
        'caddy_data',
      ]);
    }
  });
});

describe('container hardening', () => {
  for (const name of ['web', 'caddy']) {
    it(`${name} drops every capability, forbids privilege gain and has a read-only root`, () => {
      const service = BASE.services[name];
      assert.deepEqual(service?.cap_drop, ['ALL']);
      assert.deepEqual(service?.security_opt, ['no-new-privileges:true']);
      assert.equal(service?.read_only, true);
    });
  }

  it('gives Caddy only the capability to bind its ports', () => {
    assert.deepEqual(BASE.services.caddy?.cap_add, ['NET_BIND_SERVICE']);
    assert.deepEqual(BASE.services.web?.cap_add, undefined);
  });

  it('publishes no port from web: only Caddy is public', () => {
    assert.equal(BASE.services.web?.ports, undefined);
    for (const file of DEPLOYMENTS)
      assert.equal(compose(file).services.web?.ports, undefined, file);
  });
});

describe('the backend connection', () => {
  it('requires API_URL, the garnison-backend address, for the web container', () => {
    assert.match(BASE.services.web?.environment?.API_URL ?? '', /^\$\{API_URL:\?/u);
  });

  it('starts nothing but web before Caddy and needs no database, api or worker', () => {
    assert.deepEqual(Object.keys(BASE.services.caddy?.depends_on ?? {}), ['web']);
    assert.equal(BASE.services.web?.depends_on, undefined);
    const text = readFileSync(path.join(ROOT, 'infrastructure/docker/compose.base.yml'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    assert.doesNotMatch(text, /postgres|redis|api:3000|worker|bridge/iu);
  });

  it('keeps web off the internal-only network alone: it must reach garnison-backend', () => {
    assert.deepEqual(BASE.services.web?.networks, ['app', 'edge']);
  });
});

describe('release images and builds', () => {
  it('the stand runs the images the deploy built, and an install builds web from this checkout', () => {
    const stand = compose('compose.stand.yml').services;
    assert.match(stand.web?.image ?? '', /^\$\{WEB_IMAGE:\?/u);
    assert.match(stand.caddy?.image ?? '', /^\$\{CADDY_IMAGE:\?/u);
    const install = compose('compose.yml').services;
    assert.ok(install.web?.build);
    assert.match(install.caddy?.image ?? '', /^caddy:2-alpine@sha256:[0-9a-f]{64}$/u);
  });

  it('the stand publishes TLS only, and requires the settings certificates depend on', () => {
    const caddy = compose('compose.stand.yml').services.caddy;
    assert.deepEqual(caddy?.ports, ['443:443']);
    for (const name of ['ACME_EMAIL', 'APP_DOMAIN', 'DUCKDNS_TOKEN']) {
      assert.match(caddy?.environment?.[name] ?? '', /^\$\{[A-Z_]+:\?/u, name);
    }
  });
});

describe('Caddy', () => {
  const caddyfile = readFileSync(path.join(ROOT, 'infrastructure/caddy/Caddyfile'), 'utf8');

  it('serves both deployment profiles', () => {
    assert.match(caddyfile, /import \{\$CADDY_PROFILE:install\}-sites/u);
    assert.match(caddyfile, /^\(install-sites\) \{/mu);
    assert.match(caddyfile, /^\(stand-sites\) \{/mu);
  });

  it('proxies the panel to web only: /api and /health reach garnison-backend through Next rewrites', () => {
    const panel = /^\(panel\) \{\n([\s\S]*?)\n\}\n/mu.exec(caddyfile)?.[1] ?? '';
    assert.match(panel, /reverse_proxy web:3000/u);
    assert.doesNotMatch(panel, /api:3000|@api|@internal/u);
  });

  it('masks the upload token in the access log', () => {
    assert.match(caddyfile, /\(\/upload\/\|\[\?&\]token=\)/u);
    assert.match(caddyfile, /\[REDACTED\]/u);
  });
});
