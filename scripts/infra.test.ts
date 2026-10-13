/**
 * Invariants of the deployed stack, read from `docker/compose.yml`, `docker/compose.stand.yml`
 * and the two Caddyfiles. The compose files are parsed as YAML with their `<<:` merge keys
 * resolved, so a check sees each service's effective settings and not their wording:
 *
 * - container hardening (#47, #1268, #1270): every capability dropped and only the listed
 *   ones added back, no privilege gain, read-only root filesystems, memory limits, root
 *   only where a comment in the file says why, the bridge socket reached through the panel GID;
 * - secrets and least privilege (#1034, #1250, #32): required secrets fail fast, the api and
 *   workers use the least-privilege database login, Redis requires a password and the
 *   third-party sidecar gets an ACL user limited to its own keys;
 * - data safety: AOF persistence without eviction, logical backup dumps written owner-only,
 *   Postgres sized for the connection pools, and long enough stop grace periods;
 * - the stand runs the release images by digest and matches docker/compose.yml service by
 *   service, apart from the differences listed as intended;
 * - Caddy never exposes the operator-only endpoints and masks URL credentials in its log.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');
const COMPOSE_FILES = ['docker/compose.yml', 'docker/compose.stand.yml'] as const;
const CADDYFILES = ['docker/Caddyfile', 'docker/Caddyfile.stand'] as const;

interface Service {
  image?: string;
  build?: { args?: { WORKER?: string } };
  profiles?: string[];
  pull_policy?: string;
  restart?: string;
  user?: string;
  group_add?: string[];
  read_only?: boolean;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  mem_limit?: string;
  stop_grace_period?: string;
  command?: string[];
  environment?: Record<string, unknown> | string[];
  volumes?: string[];
  [key: string]: unknown;
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8');
}

function services(file: string): Record<string, Service> {
  return (parse(read(file), { merge: true }) as { services: Record<string, Service> }).services;
}

function environmentOf(service: Service | undefined): Record<string, string> {
  const raw = service?.environment ?? {};
  if (!Array.isArray(raw)) {
    return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, String(value)]));
  }
  return Object.fromEntries(
    raw.map((entry) => {
      const [name = '', ...rest] = entry.split('=');
      return [name, rest.join('=')];
    }),
  );
}

/** One-shot image builders (`profiles: ['images']`) that only run /bin/true. */
function isImageBuilder(service: Service): boolean {
  return service.profiles?.includes('images') ?? false;
}

function seconds(duration: string | undefined): number {
  const match = /^(\d+)(s|m)$/.exec(duration ?? '');
  if (!match) return 0;
  return Number(match[1]) * (match[2] === 'm' ? 60 : 1);
}

/** Splits a shell statement into words, honouring single quotes and line continuations. */
function shellWords(statement: string): string[] {
  return [...statement.replace(/\\\n/g, ' ').matchAll(/'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? '',
  );
}

/**
 * The `redis-server` arguments: the exec-form command of docker/compose.yml, or the final
 * `exec docker-entrypoint.sh redis-server ...` statement of the stand's `sh -c` bootstrap,
 * which first converts an existing RDB into the AOF.
 */
function redisServerArguments(service: Service): string[] {
  const command = service.command ?? [];
  if (command[0] !== 'sh') return command;
  const script = command[2] ?? '';
  const start = script.indexOf('exec docker-entrypoint.sh redis-server');
  assert.ok(start >= 0, 'the stand redis bootstrap no longer execs redis-server');
  const statement = script.slice(start).split(/(?<!\\)\n/)[0] ?? '';
  const words = shellWords(statement);
  return words.slice(words.indexOf('redis-server'));
}

/** The value following `flag` in an argument list. */
function argumentAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

for (const file of COMPOSE_FILES) {
  const stack = services(file);
  const entries = Object.entries(stack);

  describe(`${file} container hardening`, () => {
    it('drops every capability and forbids privilege gain in every service but the image builders', () => {
      for (const [name, service] of entries.filter(([, service]) => !isImageBuilder(service))) {
        assert.deepEqual(service.cap_drop, ['ALL'], name);
        assert.ok(service.security_opt?.includes('no-new-privileges:true'), name);
      }
    });

    it('adds back only the capabilities a service needs', () => {
      const added = Object.fromEntries(
        entries
          .filter(([, service]) => service.cap_add)
          .map(([name, service]) => [name, service.cap_add]),
      );
      assert.deepEqual(added, {
        // chgrp of the rnsquadjs sidecar config.
        api: ['CHOWN'],
        // restic reads the media files, which the api's uid owns.
        backup: ['DAC_READ_SEARCH'],
        caddy: ['NET_BIND_SERVICE'],
        'media-permissions': ['CHOWN', 'DAC_READ_SEARCH', 'FOWNER'],
        // The entrypoints chown their data directory and drop to the service user.
        postgres: ['CHOWN', 'DAC_READ_SEARCH', 'FOWNER', 'SETGID', 'SETUID'],
        redis: ['CHOWN', 'DAC_OVERRIDE', 'SETGID', 'SETUID'],
      });
    });

    it('runs every service on a read-only root filesystem except backup and the image builders', () => {
      const writable = entries
        .filter(([, service]) => service.read_only !== true && !isImageBuilder(service))
        .map(([name]) => name);
      assert.deepEqual(writable, ['backup']);
    });

    it('limits the memory of every long-running service', () => {
      for (const [name, service] of entries.filter(([, s]) => s.restart === 'unless-stopped')) {
        assert.ok(service.mem_limit, `${name} has no mem_limit`);
      }
    });

    it('runs only the api and the media-permissions one-shot as uid 0 (#157)', () => {
      const root = entries
        .filter(([, service]) => service.user?.startsWith('0:'))
        .map(([name]) => name)
        .sort();
      assert.deepEqual(root, ['api', 'media-permissions']);
    });

    it('reaches the bridge through the runtime directory with the panel group as primary GID', () => {
      const consumers = entries.filter(([, service]) =>
        (service.volumes ?? []).some((volume) => volume.startsWith('/run/panel-host-bridge')),
      );
      assert.ok(consumers.length > 0);
      for (const [name, service] of consumers) {
        // SO_PEERCRED sees only the primary GID; group_add would make every RPC fail.
        assert.match(service.user ?? '', /^\d+:\$\{PANEL_GID:-987\}$/, name);
        assert.equal(service.group_add, undefined, name);
        // A bind of the socket file pins its inode; a bridge restart would orphan the client.
        assert.ok(
          service.volumes?.includes('/run/panel-host-bridge:/run/panel-host-bridge'),
          `${name} must mount the bridge runtime directory, not the socket file`,
        );
      }
    });

    it('stops long-running services gracefully enough to drain their work', () => {
      const minimum = (name: string): number => {
        if (name === 'worker-scheduler') return 130;
        if (name === 'postgres') return 60;
        if (name.startsWith('worker-') || ['api', 'web', 'redis'].includes(name)) return 30;
        return 0;
      };
      for (const [name, service] of entries) {
        assert.ok(
          seconds(service.stop_grace_period) >= minimum(name),
          `${name} needs stop_grace_period >= ${minimum(name)}s`,
        );
      }
    });

    it('pins every third-party image by digest', () => {
      for (const [name, service] of entries) {
        const image = service.image;
        if (!image || image.startsWith('${') || /^squad-(panel\/|server:)/.test(image)) continue;
        assert.match(image, /@sha256:[0-9a-f]{64}$/, name);
      }
    });
  });

  describe(`${file} secrets and least privilege`, () => {
    it('refuses to start without the database password, encryption key and session secret', () => {
      assert.match(
        environmentOf(stack.postgres).POSTGRES_PASSWORD ?? '',
        /^\$\{POSTGRES_PASSWORD:\?/,
      );
      const api = environmentOf(stack.api);
      assert.match(api.APP_ENCRYPTION_KEY ?? '', /^\$\{APP_ENCRYPTION_KEY:\?/);
      assert.match(api.SESSION_SECRET ?? '', /^\$\{SESSION_SECRET:\?/);
    });

    it('never falls back to a well-known restic password', () => {
      assert.doesNotMatch(read(file), /RESTIC_PASSWORD:-[^}]/);
      if (file === 'docker/compose.yml') {
        assert.match(environmentOf(stack.backup).RESTIC_PASSWORD ?? '', /^\$\{RESTIC_PASSWORD:\?/);
      }
    });

    it('connects the api and workers through PANEL_DB_USER, only the DDL runners as the owner', () => {
      const owners: string[] = [];
      for (const [name, service] of entries) {
        const url = environmentOf(service).DATABASE_URL;
        if (!url) continue;
        if (url.startsWith('postgres://admin:${POSTGRES_PASSWORD}@')) owners.push(name);
        else assert.ok(url.startsWith('postgres://${PANEL_DB_USER:-admin}:'), `${name}: ${url}`);
      }
      assert.deepEqual(owners.sort(), ['migrator', 'worker-event-partition']);
    });

    it('requires REDIS_PASSWORD and limits the sidecar ACL user to its own keys and commands', () => {
      const args = redisServerArguments(stack.redis as Service);
      assert.match(argumentAfter(args, '--requirepass') ?? '', /^\$\{REDIS_PASSWORD:\?[^}]+\}$/);

      const userAt = args.findIndex((arg, i) => arg === '--user' && args[i + 1] === 'rnsquadjs');
      assert.ok(userAt >= 0, 'no rnsquadjs ACL user');
      const rest = args.slice(userAt + 2);
      const next = rest.findIndex((arg) => arg.startsWith('--'));
      const rules = next === -1 ? rest : rest.slice(0, next);
      assert.ok(rules.includes('on') && rules.includes('resetchannels'));
      assert.match(
        rules.find((rule) => rule.startsWith('>')) ?? '',
        /^>\$\{REDIS_SIDECAR_PASSWORD:\?/,
      );
      assert.deepEqual(rules.filter((rule) => rule.startsWith('~')).sort(), [
        '~events:server:*',
        '~rnsquadjs:status:*',
        '~worker:heartbeat:rnsquadjs:*',
      ]);
      assert.deepEqual(rules.filter((rule) => rule.startsWith('+')).sort(), [
        '+info',
        '+ping',
        '+quit',
        '+set',
        '+xadd',
      ]);
      for (const broad of [
        '~*',
        'allkeys',
        '&*',
        'allchannels',
        '+@all',
        'allcommands',
        'nopass',
      ]) {
        assert.ok(!rules.includes(broad), broad);
      }
    });

    it('puts credentials in every redis:// URL', () => {
      const urls = [...read(file).matchAll(/redis:\/\/[^\s'"]+/g)].map((match) => match[0]);
      assert.ok(urls.length > 0);
      for (const url of urls) {
        assert.match(
          url,
          /^redis:\/\/(:\$\{REDIS_PASSWORD\}|rnsquadjs:\$\{REDIS_SIDECAR_PASSWORD\})@/,
        );
      }
      assert.match(
        environmentOf(stack.api).SIDECAR_REDIS_URL ?? '',
        /^redis:\/\/rnsquadjs:\$\{REDIS_SIDECAR_PASSWORD\}@127\.0\.0\.1:/,
      );
      assert.equal(environmentOf(stack.redis).REDISCLI_AUTH, '${REDIS_PASSWORD}');
      assert.equal(environmentOf(stack.backup).REDISCLI_AUTH, '${REDIS_PASSWORD}');
    });
  });

  describe(`${file} data safety`, () => {
    it('keeps every Redis write in the AOF and never evicts stream data', () => {
      const args = redisServerArguments(stack.redis as Service);
      assert.equal(argumentAfter(args, '--appendonly'), 'yes');
      assert.equal(argumentAfter(args, '--maxmemory-policy'), 'noeviction');
    });

    it('sizes Postgres for the connection pools and keeps the worst case below mem_limit', () => {
      const flags = new Map(
        (stack.postgres?.command ?? [])
          .filter((arg) => arg.includes('='))
          .map((arg) => arg.split('=') as [string, string]),
      );
      const megabytes = (value: string | undefined): number => {
        const match = /^(\d+)(MB|GB)$/.exec(value ?? '');
        assert.ok(match, `unparseable memory setting: ${value}`);
        return Number(match[1]) * (match[2] === 'GB' ? 1024 : 1);
      };
      // The per-process pools sum to ~134 connections (#1097).
      const pooledConnections = 134;
      assert.ok(Number(flags.get('max_connections')) >= 200);
      const worstCaseMb =
        megabytes(flags.get('shared_buffers')) +
        pooledConnections * megabytes(flags.get('work_mem')) +
        3 * megabytes(flags.get('maintenance_work_mem'));
      assert.equal(stack.postgres?.mem_limit, '4g');
      assert.ok(worstCaseMb < 0.75 * 4 * 1024, `${worstCaseMb} MB`);
    });

    it('backs up owner-only logical dumps and the media, never the raw data volumes', () => {
      const backup = stack.backup as Service;
      const environment = environmentOf(backup);
      assert.equal(environment.RESTIC_BACKUP_SOURCES, '/data /media');
      assert.ok(backup.volumes?.includes('backup_dump:/data'));
      assert.ok(!(backup.volumes ?? []).some((volume) => /postgres|redis/.test(volume)));
      const commands = (environment.PRE_COMMANDS ?? '').split('\n').map((line) => line.trim());
      assert.equal(commands[0], 'umask 077');
      assert.ok(commands.some((line) => /pg_dump .*-Fc/.test(line)));
      assert.ok(commands.some((line) => /redis-cli .*--rdb/.test(line)));
    });
  });
}

describe('docker/compose.stand.yml against docker/compose.yml', () => {
  const compose = services('docker/compose.yml');
  const stand = services('docker/compose.stand.yml');
  /** Storage and edge services that differ by design (named volumes, DNS-01 certificates). */
  const INFRASTRUCTURE = new Set(['caddy', 'postgres', 'redis']);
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
  const ENVIRONMENT_ONLY_IN_COMPOSE: Record<string, string[]> = { caddy: ['APP_IP', 'TLS_ISSUER'] };
  const ENVIRONMENT_ONLY_IN_STAND: Record<string, string[]> = {
    caddy: ['CADDYFILE_SHA', 'DUCKDNS_TOKEN', 'SQUADCALC_UPSTREAM'],
  };

  it('defines the same services', () => {
    assert.deepEqual(Object.keys(stand).sort(), Object.keys(compose).sort());
  });

  it('gives every service the same runtime settings, environment variables and volumes', () => {
    for (const [name, reference] of Object.entries(compose)) {
      const counterpart = stand[name] as Service;
      for (const key of SHARED_KEYS) {
        assert.deepEqual(counterpart[key], reference[key], `${name}.${key}`);
      }
      const worker = reference.build?.args?.WORKER;
      const here = Object.keys(environmentOf(reference)).filter(
        (key) => !(ENVIRONMENT_ONLY_IN_COMPOSE[name] ?? []).includes(key),
      );
      const there = Object.keys(environmentOf(counterpart)).filter(
        (key) =>
          !(ENVIRONMENT_ONLY_IN_STAND[name] ?? []).includes(key) && !(key === 'WORKER' && worker),
      );
      assert.deepEqual(there.sort(), here.sort(), `${name} environment`);
      // The stand runs one shared workers image and picks the worker at start-up.
      if (worker) assert.equal(environmentOf(counterpart).WORKER, worker, name);
      if (!INFRASTRUCTURE.has(name)) {
        assert.deepEqual(counterpart.volumes, reference.volumes, `${name} volumes`);
      }
    }
  });

  it('runs the release images by the digest the deploy records and never builds them on the host', () => {
    const variable = (name: string): string => {
      if (name === 'migrator' || name === 'api' || name === 'media-permissions') return 'API_IMAGE';
      if (name === 'caddy') return 'CADDY_IMAGE';
      if (name === 'web') return 'WEB_IMAGE';
      return 'WORKERS_IMAGE';
    };
    for (const [name, service] of Object.entries(stand)) {
      if (['postgres', 'redis', 'backup'].includes(name) || isImageBuilder(service)) {
        // A host-built short name must never resolve to somebody's Docker Hub image.
        if (service.build) assert.equal(service.pull_policy, 'never', name);
        continue;
      }
      assert.equal(service.image, `\${${variable(name)}:?${variable(name)}_is_required}`, name);
      assert.equal(service.build, undefined, name);
    }
  });
});

describe('docker/compose.yml for several checkouts on one machine', () => {
  const composeAvailable = spawnSync('docker', ['compose', 'version']).status === 0;

  /** Renders docker/compose.yml with only `variables` set, so the caller's environment cannot leak in. */
  function render(variables: Record<string, string> = {}): {
    name: string;
    services: Record<string, Service & { ports?: { published: string }[] }>;
    volumes: Record<string, { name: string }>;
  } {
    const result = spawnSync(
      'docker',
      ['compose', '-f', 'docker/compose.yml', 'config', '--format', 'json'],
      {
        cwd: REPOSITORY_ROOT,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '/tmp',
          POSTGRES_PASSWORD: 'pgpw',
          REDIS_PASSWORD: 'rpw',
          REDIS_SIDECAR_PASSWORD: 'spw',
          APP_ENCRYPTION_KEY: 'key',
          SESSION_SECRET: 'secret',
          RESTIC_PASSWORD: 'restic',
          DATA_DIR: './data',
          ...variables,
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }

  function summary(rendered: ReturnType<typeof render>) {
    return {
      name: rendered.name,
      ports: Object.values(rendered.services)
        .flatMap((service) => service.ports ?? [])
        .map((port) => Number(port.published))
        .sort((a, b) => a - b),
      rconDatabase: environmentOf(rendered.services['worker-rcon']).DATABASE_URL,
      rconRedis: environmentOf(rendered.services['worker-rcon']).REDIS_URL,
      sidecarRedis: environmentOf(rendered.services.api).SIDECAR_REDIS_URL,
      postgresVolume: rendered.volumes.postgres18_data?.name,
    };
  }

  it(
    'keeps the project name and host ports existing installs run under',
    { skip: !composeAvailable },
    () => {
      assert.deepEqual(summary(render()), {
        name: 'squad-admin-panel',
        ports: [80, 443, 5432, 6379],
        rconDatabase: 'postgres://admin:pgpw@127.0.0.1:5432/admin',
        rconRedis: 'redis://:rpw@127.0.0.1:6379',
        sidecarRedis: 'redis://rnsquadjs:spw@127.0.0.1:6379',
        postgresVolume: 'squad-admin-panel_postgres18_data',
      });
    },
  );

  it(
    'moves the project name, ports and loopback URLs with the isolation variables',
    { skip: !composeAvailable },
    () => {
      const rendered = render({
        COMPOSE_PROJECT_NAME: 'wt-two',
        CADDY_HTTP_PORT: '8080',
        CADDY_HTTPS_PORT: '8443',
        POSTGRES_HOST_PORT: '15432',
        REDIS_HOST_PORT: '16379',
      });
      assert.deepEqual(summary(rendered), {
        name: 'wt-two',
        ports: [8080, 8443, 15432, 16379],
        rconDatabase: 'postgres://admin:pgpw@127.0.0.1:15432/admin',
        rconRedis: 'redis://:rpw@127.0.0.1:16379',
        sidecarRedis: 'redis://rnsquadjs:spw@127.0.0.1:16379',
        postgresVolume: 'wt-two_postgres18_data',
      });
    },
  );
});

describe('Caddy', () => {
  /** A `<field> regexp "<pattern>" "<replacement>"` log filter as a function. */
  function fieldRedaction(caddyfile: string, field: string): (value: string) => string {
    const line = caddyfile.split('\n').find((l) => l.trim().startsWith(`${field} regexp `));
    const match = line?.match(/regexp "(.+)" "(.+)"\s*$/);
    assert.ok(match?.[1] && match[2], `no \`${field} regexp\` filter`);
    // RE2's (?i) prefix becomes the JS i flag; the patterns use the common subset.
    const pattern = new RegExp(match[1].replace(/^\(\?i\)/, ''), 'gi');
    const replacement = match[2];
    return (value) => value.replace(pattern, replacement);
  }

  for (const file of CADDYFILES) {
    const source = read(file);

    it(`${file} never proxies the operator-only /metrics and /ready to the api (#9)`, () => {
      const matcher = source.split('\n').find((line) => /^\s*@api\s+path\s/.test(line));
      const paths = matcher?.trim().split(/\s+/).slice(2) ?? [];
      assert.ok(paths.includes('/api/*') && paths.includes('/health'));
      assert.ok(!paths.some((p) => p.startsWith('/metrics') || p.startsWith('/ready')));
      // A `handle` block, because Caddy orders `handle` before a bare `respond`.
      assert.match(
        source,
        /@internal path \/metrics\* \/ready\*\s+handle @internal \{\s+respond 404/,
      );
    });

    it(`${file} masks the URL credentials of the public flows in its access log`, () => {
      const redactUri = fieldRedaction(source, 'request>uri');
      const redactReferer = fieldRedaction(source, 'request>headers>Referer');
      for (const [uri, expected] of [
        ['/api/v1/public/media?token=secret&x=1', '/api/v1/public/media?token=[REDACTED]&x=1'],
        ['/api/v1/public/media?x=1&token=secret', '/api/v1/public/media?x=1&token=[REDACTED]'],
        ['/upload/secret?a=b', '/upload/[REDACTED]?a=b'],
        ['/appeal/secret', '/appeal/[REDACTED]'],
        ['/api/v1/public/appeals/secret', '/api/v1/public/appeals/[REDACTED]'],
        ['/api/v1/public/appeals', '/api/v1/public/appeals'],
        ['/api/v1/servers?limit=5', '/api/v1/servers?limit=5'],
      ] as const) {
        assert.equal(redactUri(uri), expected);
      }
      for (const [referer, expected] of [
        ['https://panel.test/upload/secret', 'https://panel.test/upload/[REDACTED]'],
        ['https://panel.test/appeal/secret?x=1', 'https://panel.test/appeal/[REDACTED]?x=1'],
        ['https://panel.test/p?token=secret', 'https://panel.test/p?token=[REDACTED]'],
        ['https://panel.test/servers/1', 'https://panel.test/servers/1'],
      ] as const) {
        assert.equal(redactReferer(referer), expected);
      }
    });
  }
});
