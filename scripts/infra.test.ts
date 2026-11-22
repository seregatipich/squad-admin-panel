/**
 * Invariants of the deployed stack, read from the configuration Docker Compose renders for each
 * deployment (`docker compose config --format json` with fake variables, so what is asserted is
 * what would run: `extends`, merge keys, `!reset` and interpolation all resolved) and from
 * `infrastructure/caddy/Caddyfile`. Both deployments, `infrastructure/docker/compose.yml` (an install) and
 * `infrastructure/docker/compose.stand.yml` (the dev stand), take every service from `infrastructure/docker/compose.base.yml`
 * through `extends` and add only what differs:
 *
 * - container hardening (#47, #1268, #1270, #157): every capability dropped and only the listed
 *   ones added back, no privilege gain, read-only root filesystems, memory limits, uid 0 only
 *   where the reason is written down, the bridge socket reached through the panel GID;
 * - network segmentation: which service sits on which of the five networks, that the
 *   databases are reachable only from the services that use them, that the edge carries no
 *   database client, and what is published on the host;
 * - secrets and least privilege (#1034, #1250, #32, #152): required secrets fail fast, the api and
 *   workers use the least-privilege database login, both deployments carry their secrets as
 *   Docker secret files (the same twelve, written by infrastructure/operations/write-secrets.sh)
 *   instead of environment values, Redis requires a password and the third-party sidecar gets
 *   an ACL user limited to its own keys;
 * - one workers image: every worker service of a deployment runs the same image and picks its
 *   worker with WORKER at start-up;
 * - data safety: AOF persistence without eviction, logical backup dumps written owner-only,
 *   Postgres sized for the connection pools, and long enough stop grace periods;
 * - both deployments extend every base service; the stand runs the release images and matches
 *   infrastructure/docker/compose.yml service by service, apart from the differences listed as intended, and
 *   ignores the checkout-isolation variables of an install;
 * - Caddy never exposes the operator-only endpoints and masks URL credentials in its log, and
 *   CADDY_PROFILE serves each deployment its own sites around the same panel routes.
 *
 * The rendered suites need Docker with Compose; without it they are skipped.
 */
import assert from 'node:assert/strict';
import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');
const COMPOSE_FILES = [
  'infrastructure/docker/compose.yml',
  'infrastructure/docker/compose.stand.yml',
] as const;
const BASE_FILE = 'infrastructure/docker/compose.base.yml';
const COMPOSE_AVAILABLE = spawnSync('docker', ['compose', 'version']).status === 0;

interface Port {
  host_ip?: string;
  target: number;
  published: string;
  protocol: string;
}

interface Mount {
  type: string;
  source?: string;
  target: string;
  read_only?: boolean;
}

interface Service {
  image?: string;
  build?: { context?: string; dockerfile?: string; args?: Record<string, string> };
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
  entrypoint?: string[];
  environment?: Record<string, string | null>;
  volumes?: Mount[];
  networks?: Record<string, unknown> | null;
  network_mode?: string;
  ports?: Port[];
  secrets?: { source: string; target: string }[];
  labels?: Record<string, string>;
  depends_on?: Record<string, { condition: string }>;
  extra_hosts?: string[];
  [key: string]: unknown;
}

interface Rendered {
  name: string;
  services: Record<string, Service>;
  networks: Record<string, { internal?: boolean; name: string }>;
  secrets?: Record<string, { file: string }>;
  volumes: Record<string, { name: string }>;
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8');
}

/**
 * The fake secrets every render is given. Each is distinct and long enough to be searched for,
 * so a test can tell whether a value leaked into a service's rendered configuration.
 */
const SECRET_VALUES = {
  POSTGRES_PASSWORD: 'fake-postgres-password-0001',
  APP_ENCRYPTION_KEY: 'fake-encryption-key-0002',
  SESSION_SECRET: 'fake-session-secret-0003',
  PANEL_DB_PASSWORD: 'fake-panel-db-password-0004',
  REDIS_PASSWORD: 'fake-redis-password-0005',
  REDIS_SIDECAR_PASSWORD: 'fake-sidecar-password-0006',
};

const INSTALL_VARIABLES: Record<string, string> = {
  ...SECRET_VALUES,
  PANEL_DB_USER: 'panel_app',
  RESTIC_PASSWORD: 'fake-restic-password-0007',
  PANEL_GID: '986',
  JOURNAL_GID: '998',
  DATA_DIR: '/srv/panel-data',
  PANEL_SECRETS_DIR: '/srv/panel-secrets',
  SECRETS_SHA: 'abc123',
};

const STAND_VARIABLES: Record<string, string> = {
  ...INSTALL_VARIABLES,
  API_IMAGE: 'squad-panel/api:img-test',
  WEB_IMAGE: 'squad-panel/web:img-test',
  WORKERS_IMAGE: 'squad-panel/workers:img-test',
  CADDY_IMAGE: 'squad-panel/caddy:img-test',
  APP_DOMAIN: 'stand.example',
  PANEL_PUBLIC_URL: 'https://stand.example',
  ACME_EMAIL: 'ops@stand.example',
  DUCKDNS_TOKEN: 'fake-duckdns-token-0008',
};

/**
 * Renders FILE with only `variables` set (and every profile on), so the caller's environment
 * cannot leak in.
 *
 * @param file - The compose file, relative to the repository root.
 * @param variables - The interpolation variables to set.
 * @param omit - Variables to remove from `variables`, to see a required one fail.
 */
function renderResult(
  file: string,
  variables: Record<string, string>,
  omit: string[] = [],
): SpawnSyncReturns<string> {
  const set = Object.fromEntries(Object.entries(variables).filter(([key]) => !omit.includes(key)));
  return spawnSync(
    'docker',
    [
      'compose',
      '--profile',
      'migrate',
      '--profile',
      'backup',
      '--profile',
      'images',
      '-f',
      file,
      'config',
      '--format',
      'json',
    ],
    {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/tmp', ...set },
    },
  );
}

function render(
  file: string,
  variables: Record<string, string> = file.includes('stand') ? STAND_VARIABLES : INSTALL_VARIABLES,
): Rendered {
  const result = renderResult(file, variables);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as Rendered;
}

/** One lazily rendered stack per deployment, with the default fake variables. */
const stacks: Record<string, Rendered> = {};
function stackOf(file: string): Rendered {
  stacks[file] ??= render(file);
  return stacks[file];
}

/** The declared `services:` of FILE with merge keys resolved, but without `extends` applied. */
function declaredServices(file: string): Record<string, { extends?: unknown }> {
  const reset = { tag: '!reset', resolve: () => null };
  return (
    parse(read(file), { merge: true, maxAliasCount: -1, customTags: [reset] }) as {
      services: Record<string, { extends?: unknown }>;
    }
  ).services;
}

function environmentOf(service: Service | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(service?.environment ?? {}).map(([key, value]) => [key, String(value)]),
  );
}

/** One-shot image builders (`profiles: ['images']`) that only run /bin/true. */
function isImageBuilder(service: Service): boolean {
  return service.profiles?.includes('images') ?? false;
}

function seconds(duration: string | undefined): number {
  const match = /^(?:(\d+)m)?(?:(\d+)s)?$/.exec(duration ?? '');
  return Number(match?.[1] ?? 0) * 60 + Number(match?.[2] ?? 0);
}

/** Splits a shell statement into words, honouring quotes and line continuations. */
function shellWords(statement: string): string[] {
  return [...statement.replace(/\\\n/g, ' ').matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? '',
  );
}

/**
 * The `redis-server` arguments: the final `exec docker-entrypoint.sh redis-server ...` statement
 * of the `sh -c` bootstrap both deployments share, which first converts an existing RDB into the
 * AOF and reads the passwords from their Docker secret files.
 */
function redisServerArguments(service: Service): string[] {
  const command = (service.command ?? []).map(unescaped);
  assert.equal(command[0], 'sh', 'the redis service no longer starts through the sh bootstrap');
  const script = command[2] ?? '';
  const start = script.indexOf('exec docker-entrypoint.sh redis-server');
  assert.ok(start >= 0, 'the redis bootstrap no longer execs redis-server');
  const statement = script.slice(start).split(/(?<!\\)\n/)[0] ?? '';
  const words = shellWords(statement);
  return words.slice(words.indexOf('redis-server'));
}

/** The value following `flag` in an argument list. */
function argumentAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

/** A rendered command with Compose's `$$` escape for a literal `$` undone. */
function unescaped(text: string): string {
  return text.replaceAll('$$', '$');
}

/** The networks a rendered service is attached to, sorted. */
function networksOf(service: Service): string[] {
  return Object.keys(service.networks ?? {}).sort();
}

/** The services an image's default user makes root: the Caddy, Postgres, Redis and restic images. */
const ROOT_BY_IMAGE = ['backup', 'caddy', 'postgres', 'redis'];

/** The workers that call the internet (SSH log sources and GeoIP, Discord, Steam, bans). */
const EGRESS_WORKERS = [
  'worker-ban-sync',
  'worker-discord',
  'worker-log-ingest',
  'worker-steam-refresh',
];

/** The networks each service is on; `null` is a service on the host network or none. */
function expectedNetworks(name: string, service: Service): string[] | null {
  if (service.network_mode) return null;
  if (name === 'caddy') return ['app', 'edge'];
  if (name === 'web') return ['app'];
  if (name === 'api') return ['app', 'data', 'egress'];
  if (name === 'postgres' || name === 'redis') return ['data', 'loopback'];
  if (name === 'backup') return ['data', 'egress'];
  if (EGRESS_WORKERS.includes(name)) return ['data', 'egress'];
  return ['data'];
}

for (const file of COMPOSE_FILES) {
  describe(`${file} container hardening`, { skip: !COMPOSE_AVAILABLE }, () => {
    const entries = Object.entries(stackOf(file).services);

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
        // chgrp of the rnsquadjs sidecar config, needed only when the api runs as uid 0.
        api: ['CHOWN'],
        // restic reads the media files, which the api's uid owns.
        backup: ['DAC_READ_SEARCH'],
        caddy: ['NET_BIND_SERVICE'],
        'media-permissions': ['CHOWN', 'DAC_READ_SEARCH', 'FOWNER'],
        // The entrypoints chown their data directory and drop to the service user.
        postgres: ['CHOWN', 'DAC_READ_SEARCH', 'FOWNER', 'SETGID', 'SETUID'],
        redis: ['CHOWN', 'DAC_OVERRIDE', 'SETGID', 'SETUID'],
        'rnsquadjs-permissions': ['CHOWN', 'DAC_READ_SEARCH', 'FOWNER'],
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

    it('runs as uid 0 only the two permission one-shots and the images whose entrypoint must (#157)', () => {
      const explicitRoot = entries
        .filter(([, service]) => service.user?.startsWith('0:'))
        .map(([name]) => name)
        .sort();
      assert.deepEqual(explicitRoot, ['media-permissions', 'rnsquadjs-permissions']);

      // No `user:` means the image's own: `node` for the web image (images.test.ts pins
      // USER node), root for the third-party images that start as root to bind a port, fix a
      // data directory's owner and drop privileges, or run restic.
      const imageDefault = entries
        .filter(([, service]) => service.user === undefined && !isImageBuilder(service))
        .map(([name]) => name)
        .sort();
      assert.deepEqual(imageDefault, [...ROOT_BY_IMAGE, 'web'].sort());
    });

    it('runs the api, the migrator and every worker as uid 1000 with the panel GID as primary group', () => {
      for (const [name, service] of entries) {
        if (!(name === 'api' || name === 'migrator' || name.startsWith('worker-'))) continue;
        assert.equal(service.user, '1000:986', name);
      }
    });

    it('lets the api fall back to uid 0 with API_UID, for a host whose bridge predates the 0770 sidecar tree', () => {
      const variables = file.includes('stand') ? STAND_VARIABLES : INSTALL_VARIABLES;
      assert.equal(stackOf(file).services.api?.user, '1000:986');
      assert.equal(render(file, { ...variables, API_UID: '0' }).services.api?.user, '0:986');
    });

    it('reaches the bridge through its own role directory with the panel group as primary GID', () => {
      // The api keeps the whole runtime directory (its socket is bridge.sock in it); every worker
      // mounts only the directory of its role, at the same path, so it cannot reach another role.
      const mountSource: Record<string, string> = {
        api: '/run/panel-host-bridge',
        'worker-config-sync': '/run/panel-host-bridge/config-sync',
        'worker-log-ingest': '/run/panel-host-bridge/log-ingest',
        'worker-metrics-sampler': '/run/panel-host-bridge/metrics-sampler',
        'worker-scheduler': '/run/panel-host-bridge/scheduler',
      };
      const consumers = entries.filter(([, service]) =>
        (service.volumes ?? []).some((volume) => volume.target === '/run/panel-host-bridge'),
      );
      assert.deepEqual(consumers.map(([name]) => name).sort(), [
        'api',
        'worker-config-sync',
        'worker-log-ingest',
        'worker-metrics-sampler',
        'worker-scheduler',
      ]);
      for (const [name, service] of consumers) {
        // SO_PEERCRED sees only the primary GID; group_add would make every RPC fail.
        assert.match(service.user ?? '', /^\d+:986$/, name);
        assert.equal(service.group_add, undefined, name);
        // A bind of the socket file pins its inode; a bridge restart would orphan the client.
        const mounts = (service.volumes ?? []).filter(
          (volume) => volume.target === '/run/panel-host-bridge',
        );
        assert.equal(mounts.length, 1, `${name} must mount the bridge directory once`);
        assert.equal(mounts[0]?.source, mountSource[name], `${name} must mount its role directory`);
      }
    });

    it('names the bridge socket explicitly for every consumer, which no longer gets it by default outside production (#209)', () => {
      const socketVariable: Record<string, string> = {
        api: 'BRIDGE_SOCKET',
        'worker-config-sync': 'PANEL_BRIDGE_SOCKET',
        'worker-log-ingest': 'BRIDGE_SOCKET',
        'worker-metrics-sampler': 'BRIDGE_SOCKET',
        'worker-scheduler': 'PANEL_BRIDGE_SOCKET',
      };
      const services = stackOf(file).services;
      for (const [name, variable] of Object.entries(socketVariable)) {
        assert.equal(
          environmentOf(services[name])[variable],
          '/run/panel-host-bridge/bridge.sock',
          `${name} must set ${variable}`,
        );
      }
    });

    it('forwards the documented match tuning of worker-log-ingest from the operator environment (#186)', () => {
      const variables = file.includes('stand') ? STAND_VARIABLES : INSTALL_VARIABLES;
      const forwarded = environmentOf(
        render(file, {
          ...variables,
          MATCH_LOG_SILENCE_HOURS: '12',
          MATCH_SEED_ONLINE_THRESHOLD: '30',
        }).services['worker-log-ingest'],
      );
      assert.equal(forwarded.MATCH_LOG_SILENCE_HOURS, '12');
      assert.equal(forwarded.MATCH_SEED_ONLINE_THRESHOLD, '30');

      const unset = environmentOf(stackOf(file).services['worker-log-ingest']);
      assert.equal(unset.MATCH_LOG_SILENCE_HOURS, '');
      assert.equal(unset.MATCH_SEED_ONLINE_THRESHOLD, '');
    });

    it('forwards the alert channel settings of worker-log-ingest from the operator environment (#283)', () => {
      const alertVariables = {
        ALERT_SMTP_URL: 'smtp://mail.example:587',
        ALERT_EMAIL_FROM: 'alerts@mail.example',
        ALERT_EMAIL_TO: 'ops@mail.example',
        ALERT_VAPID_PUBLIC_KEY: 'fake-vapid-public-0009',
        ALERT_VAPID_PRIVATE_KEY: 'fake-vapid-private-0010',
      };
      const variables = file.includes('stand') ? STAND_VARIABLES : INSTALL_VARIABLES;
      const forwarded = environmentOf(
        render(file, { ...variables, ...alertVariables }).services['worker-log-ingest'],
      );
      const unset = environmentOf(stackOf(file).services['worker-log-ingest']);
      for (const [name, value] of Object.entries(alertVariables)) {
        assert.equal(forwarded[name], value, name);
        assert.equal(unset[name], '', name);
      }
    });

    it('reads the host journal through the journal group as a supplementary group only', () => {
      const diagFlush = stackOf(file).services['worker-diag-flush'];
      assert.deepEqual(diagFlush?.group_add, ['998']);
      assert.equal(diagFlush?.user, '1000:986');
    });

    it('runs the permission one-shots offline, before the api that relies on them', () => {
      const services = stackOf(file).services;
      for (const name of ['media-permissions', 'rnsquadjs-permissions']) {
        assert.equal(services[name]?.network_mode, 'none', name);
        assert.equal(services[name]?.restart, 'no', name);
        assert.equal(services.api?.depends_on?.[name]?.condition, 'service_completed_successfully');
      }
      const script = (services['rnsquadjs-permissions']?.command ?? []).map(unescaped).join('\n');
      assert.match(script, /chgrp -h "\$PANEL_GID"/);
      assert.match(script, /chmod 0770/);
      // The tree's contents are the bridge's: only the root and each server's directory change.
      assert.match(script, /-maxdepth 1 -type d/);
      assert.deepEqual(
        services['rnsquadjs-permissions']?.volumes?.map(({ source, target }) => [source, target]),
        [['/run/squad-panel/rnsquadjs', '/run/squad-panel/rnsquadjs']],
      );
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
        if (!image || /^squad-(panel\/|server:|admin-panel-workers$)/.test(image)) continue;
        assert.match(image, /@sha256:[0-9a-f]{64}$/, name);
      }
    });
  });

  describe(`${file} network segmentation`, { skip: !COMPOSE_AVAILABLE }, () => {
    const stack = stackOf(file);
    const entries = Object.entries(stack.services);

    it('declares the five networks, `app` and `data` without a route out', () => {
      assert.deepEqual(Object.keys(stack.networks).sort(), [
        'app',
        'data',
        'edge',
        'egress',
        'loopback',
      ]);
      const internal = Object.entries(stack.networks)
        .filter(([, network]) => network.internal)
        .map(([name]) => name);
      assert.deepEqual(internal.sort(), ['app', 'data']);
    });

    it('puts every service on exactly the networks it needs', () => {
      for (const [name, service] of entries) {
        const expected = expectedNetworks(name, service);
        if (expected === null) {
          assert.deepEqual(networksOf(service), [], `${name} is on the host or no network`);
          continue;
        }
        assert.deepEqual(networksOf(service), expected, name);
      }
      assert.equal(stack.services['worker-rcon']?.network_mode, 'host');
      assert.deepEqual(
        entries.filter(([, service]) => service.network_mode === 'host').map(([name]) => name),
        ['worker-rcon'],
      );
    });

    it('reaches postgres and redis only from the services that use them', () => {
      const clients = (database: string): string[] =>
        entries
          .filter(([name, service]) => name !== database && networksOf(service).includes('data'))
          .map(([name]) => name)
          .sort();
      const dataClients = clients('postgres');
      // Nothing public-facing and nothing that only serves pages is a database client.
      for (const outsider of ['caddy', 'web']) {
        assert.ok(!dataClients.includes(outsider), outsider);
      }
      // The loopback network holds the two databases alone.
      const onLoopback = entries
        .filter(([, service]) => networksOf(service).includes('loopback'))
        .map(([name]) => name)
        .sort();
      assert.deepEqual(onLoopback, ['postgres', 'redis']);
      // The edge holds the reverse proxy alone.
      assert.deepEqual(
        entries.filter(([, service]) => networksOf(service).includes('edge')).map(([name]) => name),
        ['caddy'],
      );
    });

    it('gives only the services that call the internet a route out', () => {
      const routedOut = entries
        .filter(([, service]) =>
          networksOf(service).some((network) => !stack.networks[network]?.internal),
        )
        .map(([name]) => name)
        .sort();
      assert.deepEqual(
        routedOut,
        ['api', 'backup', 'caddy', 'postgres', 'redis', ...EGRESS_WORKERS].sort(),
      );
    });

    it('publishes only the proxy ports and the two databases on the host loopback', () => {
      const published = entries
        .filter(([, service]) => (service.ports ?? []).length > 0)
        .map(([name, service]) => [
          name,
          (service.ports ?? []).map((port) => `${port.host_ip ?? '*'}:${port.published}`).sort(),
        ]);
      const expected =
        file === 'infrastructure/docker/compose.yml'
          ? [
              ['caddy', ['*:443', '*:80']],
              ['postgres', ['127.0.0.1:5432']],
              ['redis', ['127.0.0.1:6379']],
            ]
          : [
              ['caddy', ['*:443']],
              ['postgres', ['127.0.0.1:5432']],
              ['redis', ['127.0.0.1:6379']],
            ];
      assert.deepEqual(published, expected);
    });
  });

  describe(`${file} secrets and least privilege`, { skip: !COMPOSE_AVAILABLE }, () => {
    const stack = stackOf(file);
    const entries = Object.entries(stack.services);
    const isStand = file.includes('stand');
    const variables = isStand ? STAND_VARIABLES : INSTALL_VARIABLES;

    it('refuses to render without the database login, the secrets directory and what the backup reads', () => {
      // The other secrets reach the services as files, so their values are not compose variables:
      // write-secrets.sh refuses to run without them (scripts/write-secrets.test.ts).
      const required = [
        'POSTGRES_PASSWORD',
        'PANEL_DB_USER',
        'PANEL_SECRETS_DIR',
        'REDIS_PASSWORD',
      ];
      for (const variable of required) {
        const result = renderResult(file, variables, [variable]);
        assert.notEqual(result.status, 0, `${variable} is optional`);
        assert.match(result.stderr, new RegExp(variable), variable);
      }
    });

    it('never falls back to a well-known restic password', () => {
      assert.doesNotMatch(read(file) + read(BASE_FILE), /RESTIC_PASSWORD:-[^}]/);
      if (!isStand) {
        const missing = renderResult(file, variables, ['RESTIC_PASSWORD']);
        assert.notEqual(missing.status, 0);
        assert.match(missing.stderr, /RESTIC_PASSWORD/);
      }
    });

    it('connects the api and workers through PANEL_DB_USER, only the DDL runners as the owner', () => {
      const owners: string[] = [];
      for (const [name, service] of entries) {
        const environment = environmentOf(service);
        assert.equal(environment.DATABASE_URL, undefined, `${name}: inline DATABASE_URL`);
        const secret = environment.DATABASE_URL_FILE;
        if (!secret) continue;
        if (secret === '/run/secrets/database_owner_url') owners.push(name);
        else assert.match(secret, /^\/run\/secrets\/database_url(_host)?$/, name);
      }
      assert.deepEqual(owners.sort(), ['migrator', 'worker-event-partition']);
      // The migrator provisions the login the others connect as.
      assert.equal(environmentOf(stack.services.migrator).PANEL_DB_USER, 'panel_app');
    });

    it('requires REDIS_PASSWORD and limits the sidecar ACL user to its own keys and commands', () => {
      const args = redisServerArguments(stack.services.redis as Service);
      assert.equal(argumentAfter(args, '--requirepass'), '$REDISCLI_AUTH');

      const userAt = args.findIndex((arg, i) => arg === '--user' && args[i + 1] === 'rnsquadjs');
      assert.ok(userAt >= 0, 'no rnsquadjs ACL user');
      const rest = args.slice(userAt + 2);
      const next = rest.findIndex((arg) => arg.startsWith('--'));
      const rules = next === -1 ? rest : rest.slice(0, next);
      assert.ok(rules.includes('on') && rules.includes('resetchannels'));
      assert.equal(
        rules.find((rule) => rule.startsWith('>')),
        '>$sidecar_password',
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

    it('carries no redis:// URL and no Redis password in the environment of any service but backup', () => {
      for (const [name, service] of entries) {
        const environment = environmentOf(service);
        const urls = Object.entries(environment).filter(([, value]) =>
          value.startsWith('redis://'),
        );
        assert.deepEqual(urls, [], name);
        if (name !== 'backup') assert.equal(environment.REDISCLI_AUTH, undefined, name);
      }
      // The backup service's redis-cli --rdb authenticates from its environment.
      assert.equal(
        environmentOf(stack.services.backup).REDISCLI_AUTH,
        SECRET_VALUES.REDIS_PASSWORD,
      );
    });
  });

  describe(`${file} data safety`, { skip: !COMPOSE_AVAILABLE }, () => {
    const stack = stackOf(file);

    it('keeps every Redis write in the AOF and never evicts stream data', () => {
      const args = redisServerArguments(stack.services.redis as Service);
      assert.equal(argumentAfter(args, '--appendonly'), 'yes');
      assert.equal(argumentAfter(args, '--maxmemory-policy'), 'noeviction');
    });

    it('sizes Postgres for the connection pools and keeps the worst case below mem_limit', () => {
      const flags = new Map(
        (stack.services.postgres?.command ?? [])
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
      assert.equal(Number(stack.services.postgres?.mem_limit), 4 * 1024 ** 3);
      assert.ok(worstCaseMb < 0.75 * 4 * 1024, `${worstCaseMb} MB`);
    });

    it('backs up owner-only logical dumps and the media, never the raw data volumes', () => {
      const backup = stack.services.backup as Service;
      const environment = environmentOf(backup);
      assert.equal(environment.RESTIC_BACKUP_SOURCES, '/data /media /servers/configs');
      assert.ok(
        backup.volumes?.some(
          (volume) => volume.source === 'backup_dump' && volume.target === '/data',
        ),
      );
      assert.ok(
        !(backup.volumes ?? []).some((volume) => /postgres|redis/.test(volume.source ?? '')),
      );
      const commands = (environment.PRE_COMMANDS ?? '').split('\n').map((line) => line.trim());
      assert.equal(commands[0], 'umask 077');
      assert.ok(commands.some((line) => /pg_dump .*-Fc/.test(line)));
      assert.ok(commands.some((line) => /redis-cli .*--rdb/.test(line)));
    });

    // regression (#208): `pg_dump -f admin.dump` truncated the last good dump before it failed,
    // leaving a 0-byte staging file. The base image evaluates PRE_COMMANDS line by line under
    // `set -e`, so a dump written elsewhere and moved on its own line replaces the good one only
    // once complete (scripts/test-backup-restore.sh runs it in the real image).
    it('writes each dump beside the last good one and moves it over that only on success', () => {
      const commands = (environmentOf(stack.services.backup).PRE_COMMANDS ?? '').split('\n');
      for (const [dump, producer] of [
        ['/data/postgres/admin.dump', /^PGPASSWORD=\S+ pg_dump .* -f (\S+)$/],
        ['/data/redis/dump.rdb', /^redis-cli .* --rdb (\S+)$/],
      ] as const) {
        const index = commands.findIndex((line) => producer.test(line));
        assert.ok(index >= 0, `no command produces ${dump}`);
        const written = producer.exec(commands[index] ?? '')?.[1] ?? '';
        assert.notEqual(written, dump, `${dump} is overwritten in place`);
        assert.equal(commands[index + 1], `mv -f ${written} ${dump}`);
      }
    });

    // regression (#208): the base image's backup script removes /run/lock/backup.lock only at its
    // very end, so a run aborted by `set -e` left it, and every later run skipped itself.
    it('releases the backup lock on every exit of a run through POST_COMMANDS_EXIT', () => {
      assert.equal(
        environmentOf(stack.services.backup).POST_COMMANDS_EXIT,
        'rm -f /run/lock/backup.lock',
      );
    });

    it('backs up the server config directories read-only, not their saved state', () => {
      const backup = stack.services.backup as Service;
      const configs = (backup.volumes ?? []).filter(
        (volume) => volume.target === '/servers/configs',
      );
      assert.deepEqual(
        configs.map(({ type, source, read_only }) => ({ type, source, read_only })),
        [{ type: 'bind', source: '/srv/panel-data/servers/configs', read_only: true }],
      );
      assert.ok(
        environmentOf(backup).RESTIC_BACKUP_SOURCES?.split(' ').includes('/servers/configs'),
      );
      assert.ok(!(backup.volumes ?? []).some((volume) => /saved/.test(volume.source ?? '')));
    });

    describe('the backup healthcheck', () => {
      const backup = stack.services.backup as Service;
      const environment = environmentOf(backup);
      const test = (backup.healthcheck as { test: string[] }).test;

      /** Runs the rendered CMD-SHELL check as Docker does, against a marker in a fresh directory. */
      function check(options: {
        ageHours?: number;
        marker?: boolean;
        checkFailed?: boolean;
        env?: Record<string, string>;
      }): { status: number | null; stdout: string; markerExists: boolean } {
        const directory = mkdtempSync(path.join(tmpdir(), 'backup-health-'));
        const marker = path.join(directory, 'last-successful-backup');
        const statusFile = path.join(directory, 'backup-check-failed');
        if (options.marker ?? true) {
          writeFileSync(marker, '');
          const mtime = Date.now() / 1000 - (options.ageHours ?? 0) * 3600;
          utimesSync(marker, mtime, mtime);
        }
        if (options.checkFailed) writeFileSync(statusFile, '');
        const result = spawnSync('/bin/sh', ['-c', unescaped(test[1] ?? '')], {
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH ?? '',
            RESTIC_PASSWORD: 'fake',
            BACKUP_MAX_AGE_HOURS: environment.BACKUP_MAX_AGE_HOURS ?? '',
            BACKUP_LAST_SUCCESS_MARKER: marker,
            BACKUP_CHECK_STATUS_FILE: statusFile,
            ...options.env,
          },
        });
        const markerExists = existsSync(marker);
        rmSync(directory, { recursive: true, force: true });
        return { status: result.status, stdout: result.stdout, markerExists };
      }

      it('is a shell check on a marker the successful run touches, 26 hours by default', () => {
        assert.equal(test[0], 'CMD-SHELL');
        assert.equal(environment.BACKUP_MAX_AGE_HOURS, '26');
        assert.equal(environment.BACKUP_LAST_SUCCESS_MARKER, '/data/last-successful-backup');
        assert.deepEqual(
          unescaped(environment.POST_COMMANDS_SUCCESS ?? '')
            .trim()
            .split('\n'),
          [`touch "\${BACKUP_LAST_SUCCESS_MARKER}"`, '/usr/local/bin/backup-check'],
        );
      });

      it('is healthy while the last successful snapshot is younger than the limit', () => {
        assert.equal(check({ ageHours: 0 }).status, 0);
        assert.equal(check({ ageHours: 25.9 }).status, 0);
      });

      // regression (#208): the container stayed healthy through five nights without a snapshot.
      it('turns unhealthy with a BACKUP_STALE line once the snapshot is older than the limit', () => {
        const stale = check({ ageHours: 27 });
        assert.equal(stale.status, 1);
        assert.match(
          stale.stdout,
          /^BACKUP_STALE: the last successful backup is 27 h old \(limit 26 h\)$/m,
        );
        assert.equal(check({ ageHours: 3, env: { BACKUP_MAX_AGE_HOURS: '2' } }).status, 1);
      });

      it('starts the clock on a staging tree that has no marker yet', () => {
        const fresh = check({ marker: false });
        assert.equal(fresh.status, 0, fresh.stdout);
        assert.ok(fresh.markerExists);
      });

      it('stays unhealthy without a password, after a failed integrity check, or with a bad limit', () => {
        assert.equal(check({ env: { RESTIC_PASSWORD: '' } }).status, 1);
        assert.equal(check({ checkFailed: true }).status, 1);
        assert.notEqual(check({ env: { BACKUP_MAX_AGE_HOURS: 'a day' } }).status, 0);
      });
    });
  });
}

for (const file of COMPOSE_FILES) {
  describe(`${file} Docker secrets`, { skip: !COMPOSE_AVAILABLE }, () => {
    const stand = stackOf(file);
    const entries = Object.entries(stand.services);
    const dockerSecretDirectory = '/run/secrets/';
    /** Services that keep an inline secret because a host script reads it from their environment. */
    const INLINE_SECRET_SERVICES = ['backup'];

    it('carries no secret value in the rendered configuration of any service but backup', () => {
      for (const [name, service] of entries) {
        if (INLINE_SECRET_SERVICES.includes(name)) continue;
        const text = JSON.stringify(service);
        for (const [variable, value] of Object.entries(SECRET_VALUES)) {
          assert.ok(!text.includes(value), `${name} renders ${variable}`);
        }
      }
    });

    it('names a mounted secret file for every NAME_FILE variable, from the secrets directory', () => {
      const declared = stand.secrets ?? {};
      assert.ok(Object.keys(declared).length > 0);
      for (const [name, secret] of Object.entries(declared)) {
        assert.equal(secret.file, `/srv/panel-secrets/${name}`, name);
      }
      for (const [name, service] of entries) {
        const mounted = (service.secrets ?? []).map((secret) => secret.source).sort();
        for (const secret of service.secrets ?? []) {
          assert.equal(secret.target, `${dockerSecretDirectory}${secret.source}`, name);
          assert.ok(declared[secret.source], `${name}: ${secret.source} is not declared`);
        }
        const referenced = Object.entries(environmentOf(service))
          .filter(([key]) => key.endsWith('_FILE'))
          .map(([, value]) => {
            assert.ok(value.startsWith(dockerSecretDirectory), `${name}: ${value}`);
            return value.slice(dockerSecretDirectory.length);
          });
        for (const file of referenced)
          assert.ok(mounted.includes(file), `${name} does not mount ${file}`);
      }
    });

    it('uses the secret each service is meant to read', () => {
      const fileOf = (name: string, variable: string): string | undefined =>
        environmentOf(stand.services[name])[`${variable}_FILE`];
      assert.equal(fileOf('api', 'DATABASE_URL'), '/run/secrets/database_url');
      assert.equal(fileOf('worker-rcon', 'DATABASE_URL'), '/run/secrets/database_url_host');
      assert.equal(fileOf('worker-rcon', 'REDIS_URL'), '/run/secrets/redis_url_host');
      assert.equal(
        fileOf('worker-event-partition', 'DATABASE_URL'),
        '/run/secrets/database_owner_url',
      );
      assert.equal(fileOf('migrator', 'DATABASE_URL'), '/run/secrets/database_owner_url');
      assert.equal(fileOf('migrator', 'PANEL_DB_PASSWORD'), '/run/secrets/panel_db_password');
      assert.equal(fileOf('api', 'SIDECAR_REDIS_URL'), '/run/secrets/sidecar_redis_url');
      assert.equal(fileOf('postgres', 'POSTGRES_PASSWORD'), '/run/secrets/postgres_password');
      for (const worker of [
        'worker-log-ingest',
        'worker-rcon',
        'worker-ban-sync',
        'worker-discord',
      ]) {
        assert.equal(
          fileOf(worker, 'APP_ENCRYPTION_KEY'),
          '/run/secrets/app_encryption_key',
          worker,
        );
      }
      assert.equal(stand.services.redis?.environment?.REDISCLI_AUTH, undefined);
    });

    it('is read by the images through the variables readSecretEnv resolves from files', () => {
      const reader = read('packages/shared-config/src/secret-env.ts');
      const names = /SECRET_ENV_NAMES = \[([^\]]+)\]/.exec(reader)?.[1] ?? '';
      const loaded = [...names.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]).sort();
      const used = new Set<string>();
      for (const [name, service] of entries) {
        for (const key of Object.keys(environmentOf(service))) {
          if (!key.endsWith('_FILE')) continue;
          // The official postgres image reads POSTGRES_PASSWORD_FILE itself.
          if (name === 'postgres') continue;
          used.add(key.slice(0, -'_FILE'.length));
        }
      }
      assert.deepEqual([...used].sort(), loaded);
    });

    it('recreates every service that mounts a secret when a secret changes', () => {
      for (const [name, service] of entries) {
        if (!service.secrets?.length || name === 'migrator') continue;
        assert.equal(service.labels?.['panel.secrets-sha'], 'abc123', name);
      }
    });

    it('lets each reader open the files, which are group-readable by the panel group', () => {
      // The files are bind-mounted as they are (mode 0640, group panel): a reader needs the panel
      // group as its primary group, or a capability that overrides the file mode.
      const capabilityReaders: Record<string, string> = {
        postgres: 'DAC_READ_SEARCH',
        redis: 'DAC_OVERRIDE',
      };
      for (const [name, service] of entries) {
        if (!service.secrets?.length) continue;
        const capability = capabilityReaders[name];
        if (capability) {
          assert.ok(service.cap_add?.includes(capability), `${name} needs ${capability}`);
          continue;
        }
        assert.match(service.user ?? '', /^\d+:986$/, name);
      }
    });
  });
}

describe(
  'infrastructure/docker/compose.stand.yml against infrastructure/docker/compose.yml',
  { skip: !COMPOSE_AVAILABLE },
  () => {
    const compose = stackOf('infrastructure/docker/compose.yml').services;
    const stand = stackOf('infrastructure/docker/compose.stand.yml').services;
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
      'networks',
      'group_add',
      'entrypoint',
    ] as const;
    const ENVIRONMENT_ONLY_IN_COMPOSE: Record<string, string[]> = {
      caddy: ['APP_IP', 'TLS_ISSUER'],
    };
    const ENVIRONMENT_ONLY_IN_STAND: Record<string, string[]> = {
      caddy: [
        'CADDYFILE_SHA',
        'CADDY_PROFILE',
        'DUCKDNS_TOKEN',
        'PUREPATH_UPSTREAM',
        'SQUADCALC_UPSTREAM',
      ],
    };

    /** The variable names of a service's environment, `NAME_FILE` counted as NAME. */
    function variableNames(service: Service, drop: string[]): string[] {
      return Object.keys(environmentOf(service))
        .map((key) => key.replace(/_FILE$/, ''))
        .filter((key) => !drop.includes(key));
    }

    it('takes every service of both deployments from the base service of the same name', () => {
      const base = Object.keys(declaredServices(BASE_FILE)).sort();
      for (const file of COMPOSE_FILES) {
        const declared = declaredServices(file);
        assert.deepEqual(Object.keys(declared).sort(), base, file);
        for (const [name, service] of Object.entries(declared)) {
          assert.deepEqual(service.extends, { file: 'compose.base.yml', service: name }, name);
        }
      }
    });

    it('defines the same services', () => {
      assert.deepEqual(Object.keys(stand).sort(), Object.keys(compose).sort());
    });

    it('gives every service the same runtime settings, environment variables and volumes', () => {
      for (const [name, reference] of Object.entries(compose)) {
        const counterpart = stand[name] as Service;
        for (const key of SHARED_KEYS) {
          assert.deepEqual(counterpart[key], reference[key], `${name}.${key}`);
        }
        const here = variableNames(reference, ENVIRONMENT_ONLY_IN_COMPOSE[name] ?? []);
        const there = variableNames(counterpart, ENVIRONMENT_ONLY_IN_STAND[name] ?? []);
        assert.deepEqual(there.sort(), here.sort(), `${name} environment`);
        assert.deepEqual(counterpart.secrets, reference.secrets, `${name} secrets`);
        if (!INFRASTRUCTURE.has(name)) {
          const mounts = (service: Service): string[] =>
            (service.volumes ?? []).map((mount) => `${mount.source}:${mount.target}`);
          assert.deepEqual(mounts(counterpart), mounts(reference), `${name} volumes`);
        }
      }
    });

    it('runs the release images the deploy records and never builds them on the host', () => {
      const variable = (name: string): string => {
        if (name === 'migrator' || name === 'api' || name.endsWith('-permissions')) return 'api';
        if (name === 'caddy') return 'caddy';
        if (name === 'web') return 'web';
        return 'workers';
      };
      for (const [name, service] of Object.entries(stand)) {
        if (['postgres', 'redis', 'backup'].includes(name) || isImageBuilder(service)) {
          // A host-built short name must never resolve to somebody's Docker Hub image.
          if (service.build) assert.equal(service.pull_policy, 'never', name);
          continue;
        }
        assert.equal(service.image, `squad-panel/${variable(name)}:img-test`, name);
        assert.equal(service.build, undefined, name);
      }
    });

    it('starts the migrator only from the deploy, so `up` never waits for it', () => {
      assert.deepEqual(stand.migrator?.profiles, ['migrate']);
      for (const [name, service] of Object.entries(stand)) {
        assert.ok(!Object.keys(service.depends_on ?? {}).includes('migrator'), name);
      }
    });

    it('lists every worker where scripts/smoke-test-images.sh looks for them', () => {
      const listed = [
        ...read('infrastructure/docker/compose.base.yml').matchAll(/^ {6}WORKER: ([a-z0-9-]+)$/gm),
      ]
        .map((match) => `worker-${match[1]}`)
        .sort();
      const workers = Object.keys(stand).filter((name) => name.startsWith('worker-'));
      assert.deepEqual(listed, workers.sort());
    });
  },
);

describe('the Docker secret files of both deployments', { skip: !COMPOSE_AVAILABLE }, () => {
  it('are the files infrastructure/operations/write-secrets.sh writes, the same in both layouts', () => {
    const written = [
      ...read('infrastructure/operations/write-secrets.sh').matchAll(/^write_secret ([a-z_]+) /gm),
    ]
      .map((match) => match[1])
      .sort();
    assert.equal(written.length, 12);
    for (const file of COMPOSE_FILES) {
      assert.deepEqual(Object.keys(stackOf(file).secrets ?? {}).sort(), written, file);
    }
  });
});

describe('one workers image', { skip: !COMPOSE_AVAILABLE }, () => {
  /** The long-running worker services of FILE, by service name. */
  function workersOf(file: string): [string, Service][] {
    return Object.entries(stackOf(file).services).filter(([name]) => name.startsWith('worker-'));
  }

  it('is built once for an install: every worker names the same image and the same build, with no WORKER argument', () => {
    const workers = workersOf('infrastructure/docker/compose.yml');
    assert.ok(workers.length > 0);
    assert.deepEqual(
      [...new Set(workers.map(([, service]) => service.image))],
      ['squad-admin-panel-workers'],
    );
    for (const [name, service] of workers) {
      assert.equal(service.build?.dockerfile, 'infrastructure/docker/worker.Dockerfile', name);
      assert.equal(service.build?.args, undefined, `${name} builds its own variant`);
    }
    assert.equal(
      new Set(workers.map(([, service]) => JSON.stringify(service.build))).size,
      1,
      'the workers build different contexts',
    );
  });

  it('is the release image on the stand, built nowhere on the host', () => {
    const workers = workersOf('infrastructure/docker/compose.stand.yml');
    assert.deepEqual(
      [...new Set(workers.map(([, service]) => service.image))],
      ['squad-panel/workers:img-test'],
    );
    for (const [name, service] of workers) assert.equal(service.build, undefined, name);
  });

  it('starts the worker its service is named for, in both layouts', () => {
    for (const file of COMPOSE_FILES) {
      for (const [name, service] of workersOf(file)) {
        assert.equal(
          environmentOf(service).WORKER,
          name.slice('worker-'.length),
          `${file} ${name}`,
        );
      }
    }
  });
});

describe(
  'infrastructure/docker/compose.yml for several checkouts on one machine',
  { skip: !COMPOSE_AVAILABLE },
  () => {
    function summary(rendered: Rendered) {
      return {
        name: rendered.name,
        ports: Object.values(rendered.services)
          .flatMap((service) => service.ports ?? [])
          .map((port) => Number(port.published))
          .sort((a, b) => a - b),
        postgresVolume: rendered.volumes.postgres18_data?.name,
        workersImage: rendered.services['worker-rcon']?.image,
      };
    }

    it('keeps the project name and host ports existing installs run under', () => {
      assert.deepEqual(summary(stackOf('infrastructure/docker/compose.yml')), {
        name: 'squad-admin-panel',
        ports: [80, 443, 5432, 6379],
        postgresVolume: 'squad-admin-panel_postgres18_data',
        workersImage: 'squad-admin-panel-workers',
      });
    });

    it('moves the project name and ports with the isolation variables', () => {
      const rendered = render('infrastructure/docker/compose.yml', {
        ...INSTALL_VARIABLES,
        COMPOSE_PROJECT_NAME: 'wt-two',
        CADDY_HTTP_PORT: '8080',
        CADDY_HTTPS_PORT: '8443',
        POSTGRES_HOST_PORT: '15432',
        REDIS_HOST_PORT: '16379',
      });
      assert.deepEqual(summary(rendered), {
        name: 'wt-two',
        ports: [8080, 8443, 15432, 16379],
        postgresVolume: 'wt-two_postgres18_data',
        workersImage: 'wt-two-workers',
      });
      // The networks follow the project name too, so two checkouts never share a database network.
      assert.equal(rendered.networks.data?.name, 'wt-two_data');
    });

    it('leaves the stand on its own ports and loopback files whatever the isolation variables say', () => {
      const rendered = render('infrastructure/docker/compose.stand.yml', {
        ...STAND_VARIABLES,
        CADDY_HTTP_PORT: '8080',
        CADDY_HTTPS_PORT: '8443',
        POSTGRES_HOST_PORT: '15432',
        REDIS_HOST_PORT: '16379',
      });
      const { ports, name } = summary(rendered);
      assert.deepEqual(
        { ports, name },
        {
          ports: [443, 5432, 6379],
          name: 'squad-admin-panel',
        },
      );
      const rcon = environmentOf(rendered.services['worker-rcon']);
      assert.equal(rcon.DATABASE_URL_FILE, '/run/secrets/database_url_host');
      assert.equal(rcon.REDIS_URL_FILE, '/run/secrets/redis_url_host');
    });
  },
);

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

  const source = read('infrastructure/caddy/Caddyfile');

  /** The body of the top-level `(NAME) { ... }` snippet. */
  function snippet(name: string): string {
    const header = `\n(${name}) {\n`;
    const start = source.indexOf(header);
    assert.ok(start >= 0, `no (${name}) snippet`);
    return source.slice(start + header.length, source.indexOf('\n}\n', start) + 1);
  }

  /** The body of the ADDRESS site inside a sites snippet. */
  function site(sites: string, address: string): string {
    const body = snippet(sites);
    const header = `\t${address} {\n`;
    const start = body.indexOf(header);
    assert.ok(start >= 0, `no ${address} site in (${sites})`);
    return body.slice(start + header.length, body.indexOf('\n\t}\n', start) + 1);
  }

  const panel = snippet('panel');
  const installSite = site(
    'install-sites',
    '{$APP_DOMAIN:admin.localhost}, https://{$APP_IP:127.0.0.1}',
  );
  const standSite = site('stand-sites', '{$APP_DOMAIN}');
  const calcSite = site('stand-sites', 'calc.{$APP_DOMAIN}');
  const purepathSite = site('stand-sites', 'purepath.{$APP_DOMAIN}');

  it('serves the same panel routes on the panel site of both profiles, and nowhere else', () => {
    assert.match(installSite, /^\t\timport panel$/m);
    assert.match(standSite, /^\t\timport panel$/m);
    assert.doesNotMatch(calcSite, /import panel|api:3000|web:3000/);
    assert.doesNotMatch(purepathSite, /import panel|api:3000|web:3000/);
    assert.equal(source.match(/^\s*import panel$/gm)?.length, 2);
  });

  it(
    'picks the sites and global options by CADDY_PROFILE: install by default, stand on the stand',
    { skip: !COMPOSE_AVAILABLE },
    () => {
      assert.match(source, /^\timport \{\$CADDY_PROFILE:install\}-global$/m);
      assert.match(source, /^import \{\$CADDY_PROFILE:install\}-sites$/m);
      // The global options block can only import a snippet that is already defined.
      assert.doesNotMatch(source.slice(source.indexOf('\n{\n')), /^\([\w-]+\) \{$/m);
      assert.equal(
        environmentOf(stackOf('infrastructure/docker/compose.stand.yml').services.caddy)
          .CADDY_PROFILE,
        'stand',
      );
      assert.equal(
        environmentOf(stackOf('infrastructure/docker/compose.yml').services.caddy).CADDY_PROFILE,
        undefined,
      );
      for (const file of COMPOSE_FILES) {
        const mount = stackOf(file).services.caddy?.volumes?.find(
          (volume) => volume.target === '/etc/caddy/Caddyfile',
        );
        assert.ok(
          mount?.read_only && mount.source?.endsWith('/infrastructure/caddy/Caddyfile'),
          file,
        );
      }
    },
  );

  it('issues install certificates through TLS_ISSUER and stand certificates through DuckDNS', () => {
    assert.match(installSite, /^\t\ttls \{\n\t\t\tissuer \{\$TLS_ISSUER:internal\}\n\t\t\}$/m);
    assert.match(snippet('install-global'), /^\tdefault_sni \{\$APP_DOMAIN:admin\.localhost\}$/m);
    assert.doesNotMatch(snippet('install-sites'), /duckdns|calc\.|SQUADCALC|purepath|PUREPATH/);
    assert.match(
      snippet('duckdns-tls'),
      /^\ttls \{\n\t\tdns duckdns \{env\.DUCKDNS_TOKEN\}\n\t\tresolvers 1\.1\.1\.1 8\.8\.8\.8\n\t\}$/m,
    );
    assert.match(standSite, /^\t\timport duckdns-tls$/m);
    assert.match(calcSite, /^\t\timport duckdns-tls$/m);
    assert.match(purepathSite, /^\t\timport duckdns-tls$/m);
    assert.equal(snippet('stand-global').trim(), '');
  });

  it(
    'proxies calc.APP_DOMAIN on the stand to SQUADCALC_UPSTREAM through the host alias',
    { skip: !COMPOSE_AVAILABLE },
    () => {
      assert.match(
        calcSite,
        /^\t\treverse_proxy \{\$SQUADCALC_UPSTREAM:host\.docker\.internal:9910\}$/m,
      );
      const caddy = stackOf('infrastructure/docker/compose.stand.yml').services.caddy as Service;
      assert.equal(environmentOf(caddy).SQUADCALC_UPSTREAM, 'host.docker.internal:9910');
      assert.deepEqual(caddy.extra_hosts, ['host.docker.internal=host-gateway']);
    },
  );

  it(
    'proxies purepath.APP_DOMAIN on the stand to PUREPATH_UPSTREAM through the host alias, and not on an install',
    { skip: !COMPOSE_AVAILABLE },
    () => {
      assert.match(
        purepathSite,
        /^\t\treverse_proxy \{\$PUREPATH_UPSTREAM:host\.docker\.internal:3010\} \{\n\t\t\tflush_interval -1\n\t\t\}$/m,
      );
      assert.match(purepathSite, /^\t\tencode zstd gzip$/m);
      assert.match(purepathSite, /^\t\t\tX-Content-Type-Options nosniff$/m);
      assert.match(purepathSite, /^\t\t\tReferrer-Policy strict-origin-when-cross-origin$/m);
      assert.match(purepathSite, /^\t\t\tX-Frame-Options DENY$/m);
      const siteHeaders = snippet('stand-sites')
        .split('\n')
        .filter((line) => /^\tpurepath\..* \{$/.test(line));
      assert.deepEqual(siteHeaders, ['\tpurepath.{$APP_DOMAIN} {']);
      const stand = stackOf('infrastructure/docker/compose.stand.yml').services.caddy as Service;
      assert.equal(environmentOf(stand).PUREPATH_UPSTREAM, 'host.docker.internal:3010');
      assert.equal(
        environmentOf(stackOf('infrastructure/docker/compose.yml').services.caddy)
          .PUREPATH_UPSTREAM,
        undefined,
      );
    },
  );

  it('never proxies the operator-only /metrics and /ready to the api (#9)', () => {
    const matcher = panel.split('\n').find((line) => /^\s*@api\s+path\s/.test(line));
    const paths = matcher?.trim().split(/\s+/).slice(2) ?? [];
    assert.ok(paths.includes('/api/*') && paths.includes('/health'));
    assert.ok(!paths.some((p) => p.startsWith('/metrics') || p.startsWith('/ready')));
    // A `handle` block, because Caddy orders `handle` before a bare `respond`.
    assert.match(panel, /@internal path \/metrics\* \/ready\*\s+handle @internal \{\s+respond 404/);
  });

  it('masks the URL credentials of the public flows in the panel access log', () => {
    const redactUri = fieldRedaction(panel, 'request>uri');
    const redactReferer = fieldRedaction(panel, 'request>headers>Referer');
    for (const [uri, expected] of [
      ['/api/v1/public/media?token=secret&x=1', '/api/v1/public/media?token=[REDACTED]&x=1'],
      ['/api/v1/public/media?x=1&token=secret', '/api/v1/public/media?x=1&token=[REDACTED]'],
      ['/upload/secret?a=b', '/upload/[REDACTED]?a=b'],
      ['/api/v1/servers?limit=5', '/api/v1/servers?limit=5'],
    ] as const) {
      assert.equal(redactUri(uri), expected);
    }
    for (const [referer, expected] of [
      ['https://panel.test/upload/secret', 'https://panel.test/upload/[REDACTED]'],
      ['https://panel.test/p?token=secret', 'https://panel.test/p?token=[REDACTED]'],
      ['https://panel.test/servers/1', 'https://panel.test/servers/1'],
    ] as const) {
      assert.equal(redactReferer(referer), expected);
    }
  });

  it('masks the overlay relay session code in the calc access log', () => {
    const redactUri = fieldRedaction(calcSite, 'request>uri');
    for (const [uri, expected] of [
      ['/relay/ABCD2345?role=page', '/relay/[REDACTED]?role=page'],
      ['/relay/abcd2345?role=overlay', '/relay/[REDACTED]?role=overlay'],
      ['/relay/health', '/relay/[REDACTED]'],
      ['/?map=x', '/?map=x'],
    ] as const) {
      assert.equal(redactUri(uri), expected);
    }
    assert.match(calcSite, /^\t\t\tformat filter \{\n\t\t\t\twrap json$/m);
  });
});
