import { describe, expect, it } from 'vitest';
import {
  BASE_FILE,
  composeDocument,
  composeService,
  composeServices,
  DEPLOYMENTS,
  environmentOf,
  listOf,
  readRepoFile,
  type Service,
} from './compose-model';

/**
 * Regression cover for the infrastructure findings of #47, asserted on the
 * effective services of both deployments (docker/compose.yml and
 * docker/compose.stand.yml, with docker/compose.base.yml extended into them)
 * and on the Dockerfiles:
 *
 * - secrets: no well-known restic password, required secrets fail fast;
 * - the stand keeps Redis AOF persistence and has the backup service;
 * - containers drop every capability, cannot gain privileges, and run as a
 *   non-root user unless a comment in the file says why not;
 * - every long-running service runs on a read-only root filesystem with an
 *   in-memory /tmp (the backup service excepted), and has memory (and, where
 *   sized, CPU) limits (#1270); postgres, redis and backup drop every
 *   capability but the few their entrypoints and scripts need;
 * - redis is capped below its memory limit and never evicts stream data;
 * - the api and workers reach Postgres through the least-privilege login;
 * - the api receives the Discord credentials;
 * - every third-party base image is pinned by digest.
 */

const COMPOSE_TEXTS = [...DEPLOYMENTS, BASE_FILE] as const;

/** Long-running panel services built from this repository (plus the proxy). */
function panelServices(file: string): string[] {
  return [...composeServices(file).keys()].filter(
    (name) =>
      name === 'caddy' ||
      name === 'migrator' ||
      name === 'api' ||
      name === 'web' ||
      name.startsWith('worker-'),
  );
}

function environment(file: string, service: string): Record<string, string> {
  return environmentOf(composeService(file, service));
}

function command(file: string, service: string): string[] {
  return (composeService(file, service).command ?? []) as string[];
}

/** The script of the stand's `sh -c` redis command. */
function standRedisScript(): string {
  const [shell, flag, script] = command('docker/compose.stand.yml', 'redis');
  expect([shell, flag]).toEqual(['sh', '-c']);
  return script ?? '';
}

/** Does LIST contain the items of SEQUENCE back to back? */
function containsSequence(list: string[], sequence: string[]): boolean {
  return list.some((_, at) => sequence.every((item, offset) => list[at + offset] === item));
}

describe('compose secrets (#1034, #1258)', () => {
  it('never falls back to a well-known restic password', () => {
    for (const file of COMPOSE_TEXTS) {
      expect(readRepoFile(file), file).not.toMatch(/RESTIC_PASSWORD:-[^}]/);
    }
  });

  it('docker/compose.yml refuses to start without the restic password', () => {
    expect(environment('docker/compose.yml', 'backup').RESTIC_PASSWORD).toBe(
      '${RESTIC_PASSWORD:?RESTIC_PASSWORD_is_required}',
    );
  });

  for (const file of DEPLOYMENTS) {
    it(`${file} refuses to start with an empty database password, encryption key or session secret`, () => {
      expect(environment(file, 'postgres').POSTGRES_PASSWORD).toBe(
        '${POSTGRES_PASSWORD:?POSTGRES_PASSWORD_is_required}',
      );
      const api = environment(file, 'api');
      expect(api.APP_ENCRYPTION_KEY).toBe('${APP_ENCRYPTION_KEY:?APP_ENCRYPTION_KEY_is_required}');
      expect(api.SESSION_SECRET).toBe('${SESSION_SECRET:?SESSION_SECRET_is_required}');
    });
  }

  it('.env.example documents how to generate the restic password', () => {
    expect(readRepoFile('.env.example')).toMatch(
      /Generate: openssl rand -hex 32\nRESTIC_PASSWORD=\n/,
    );
  });
});

describe('stand persistence and backups (#1030)', () => {
  it('runs Redis with append-only persistence on both deployments', () => {
    expect(command('docker/compose.yml', 'redis').slice(0, 3)).toEqual([
      'redis-server',
      '--appendonly',
      'yes',
    ]);
    const stand = standRedisScript();
    expect(stand).not.toContain("'--appendonly', 'no'");
    expect(stand).toMatch(/^exec docker-entrypoint\.sh redis-server --appendonly yes /m);
  });

  it('caps Redis below its container limit and never evicts stream data (#1270)', () => {
    expect(
      containsSequence(command('docker/compose.yml', 'redis'), [
        '--maxmemory',
        '768mb',
        '--maxmemory-policy',
        'noeviction',
      ]),
    ).toBe(true);
    // The stand keeps requirepass, the rnsquadjs ACL user and AOF on the same command.
    const stand = standRedisScript();
    expect(stand).toMatch(
      /exec docker-entrypoint\.sh redis-server --appendonly yes --save '' \\\n {2}--maxmemory 768mb --maxmemory-policy noeviction \\\n {2}--requirepass /,
    );
    expect(stand).toContain('--user rnsquadjs on');
  });

  describe.each(DEPLOYMENTS)('%s postgres tuning', (file) => {
    const flags = new Map(
      command(file, 'postgres')
        .map((argument) => /^([a-z_]+)=(\S+)$/.exec(argument))
        .filter((match) => match !== null)
        .map((match) => [match[1] as string, match[2] as string]),
    );
    const megabytes = (value: string | undefined): number => {
      const match = /^(\d+)(MB|GB)$/.exec(value ?? '');
      if (!match) throw new Error(`unparseable memory setting: ${value}`);
      return Number(match[1]) * (match[2] === 'GB' ? 1024 : 1);
    };

    it('sets the memory, planner and checkpoint flags', () => {
      expect(Object.fromEntries(flags)).toMatchObject({
        max_connections: '200',
        shared_buffers: '1GB',
        effective_cache_size: '3GB',
        work_mem: '8MB',
        maintenance_work_mem: '128MB',
        random_page_cost: '1.1',
        checkpoint_completion_target: '0.9',
      });
    });

    it('keeps the worst case below mem_limit: shared_buffers + one work_mem node per pooled connection + 3 autovacuum workers', () => {
      const pooledConnections = 134;
      const worstCaseMb =
        megabytes(flags.get('shared_buffers')) +
        pooledConnections * megabytes(flags.get('work_mem')) +
        3 * megabytes(flags.get('maintenance_work_mem'));
      expect(composeService(file, 'postgres').mem_limit).toBe('4g');
      expect(worstCaseMb).toBeLessThan(0.75 * 4 * 1024);
      expect(megabytes(flags.get('effective_cache_size'))).toBeLessThanOrEqual(4 * 1024);
    });
  });

  it('keeps periodic RDB snapshots off on both deployments: the AOF holds every write and backups take their own RDB', () => {
    expect(containsSequence(command('docker/compose.yml', 'redis'), ['--save', ''])).toBe(true);
    expect(standRedisScript()).toContain("--appendonly yes --save '' \\");
  });

  it("converts the stand's existing RDB into the AOF once instead of starting empty", () => {
    // Redis started with --appendonly yes ignores dump.rdb; without this step
    // the switch would drop every stream, consumer group and cached session.
    const stand = standRedisScript();
    expect(stand).toContain('if [ ! -d /data/appendonlydir ] && [ -f /data/dump.rdb ]; then');
    expect(stand).toContain('redis-cli config set appendonly yes');
  });

  it('defines the same backup service on the stand as in docker/compose.yml', () => {
    const base = composeService('docker/compose.yml', 'backup');
    const stand = composeService('docker/compose.stand.yml', 'backup');
    for (const backup of [base, stand]) {
      expect(backup.profiles).toEqual(['backup']);
      expect(backup.build).toMatchObject({ dockerfile: 'docker/restic.Dockerfile' });
      expect(environmentOf(backup)).toMatchObject({
        RESTIC_BACKUP_SOURCES: '/data /media',
        POST_COMMANDS_SUCCESS: '/usr/local/bin/backup-check',
      });
      expect(listOf(backup, 'volumes')).toEqual([
        'backup_repo:/backup',
        'backup_dump:/data',
        'media_data:/media:ro',
      ]);
    }
    expect(environmentOf(stand).PRE_COMMANDS).toBe(environmentOf(base).PRE_COMMANDS);
    // A host-built short name must never resolve to somebody's Docker Hub image.
    expect(stand.pull_policy).toBe('never');
  });

  it('binds the stand backup staging tree under DATA_DIR, where the bridge and restore.sh look', () => {
    const volumes = composeDocument('docker/compose.stand.yml').volumes ?? {};
    expect(volumes.backup_dump).toMatchObject({
      driver_opts: { o: 'bind', device: '${DATA_DIR}/backup-dump' },
    });
  });
});

describe('container hardening (#1268)', () => {
  const base = readRepoFile(BASE_FILE);

  it(`${BASE_FILE} defines the hardening fragment`, () => {
    expect(base).toMatch(
      /\nx-hardening: &hardening\n {2}cap_drop: \['ALL'\]\n {2}security_opt: \['no-new-privileges:true'\]\n/,
    );
  });

  it(`${BASE_FILE}: the hardening fragment makes the root filesystem read-only with an in-memory /tmp (#1270)`, () => {
    const fragment =
      /\nx-hardening: &hardening\n((?: {2}.*\n|\n| *#.*\n)*?)\n/.exec(base)?.[1] ?? '';
    expect(fragment).toMatch(/^ {2}read_only: true$/m);
    expect(fragment).toMatch(/^ {2}tmpfs: \['\/tmp'\]$/m);
  });

  it(`${BASE_FILE}: the worker limits fragment is 512m and 1 CPU (#1270)`, () => {
    expect(base).toMatch(
      /\nx-worker-limits: &worker-limits\n {2}mem_limit: 512m\n {2}cpus: 1\.0\n/,
    );
  });

  for (const file of DEPLOYMENTS) {
    const services = composeServices(file);
    const service = (name: string): Service => composeService(file, name);

    it(`${file}: every service except backup runs with read_only: true (#1270)`, () => {
      const writable = [...services]
        .filter(([, definition]) => definition.read_only !== true)
        .map(([name]) => name)
        .sort();
      // The remaining services are either profile-only tools (backup runs
      // restic against host volumes) or one-shot image builders that run
      // /bin/true. postgres and redis write only their data volume, /tmp and
      // (postgres) the socket directory.
      expect(writable).toEqual([
        'backup',
        'depot-init-image',
        'rnsquadjs-image',
        'squad-server-image',
      ]);
    });

    it(`${file}: postgres and redis run read-only with only the tmpfs they write to`, () => {
      expect(service('postgres').read_only).toBe(true);
      // The socket directory is owned by the postgres user (uid 70).
      expect(listOf(service('postgres'), 'tmpfs')).toEqual([
        '/tmp',
        '/var/run/postgresql:uid=70,gid=70',
      ]);
      expect(service('redis').read_only).toBe(true);
      expect(listOf(service('redis'), 'tmpfs')).toEqual(['/tmp']);
    });

    it(`${file}: postgres, redis and backup drop every capability`, () => {
      for (const name of ['postgres', 'redis', 'backup']) {
        expect(service(name).cap_drop, name).toEqual(['ALL']);
      }
    });

    it(`${file}: backup is bounded like a worker (#1270)`, () => {
      expect(service('backup')).toMatchObject({ mem_limit: '512m', cpus: 1 });
    });

    it(`${file}: limits memory of every long-running service (#1270)`, () => {
      const limits: Record<string, string> = {
        api: '1g',
        web: '1g',
        caddy: '256m',
        postgres: '4g',
        redis: '1g',
      };
      for (const [name, limit] of Object.entries(limits)) {
        expect(service(name).mem_limit, name).toBe(limit);
      }
      for (const name of ['api', 'web']) {
        expect(service(name).cpus, name).toBe(2);
      }
      for (const name of panelServices(file).filter((n) => n.startsWith('worker-'))) {
        expect(service(name), name).toMatchObject({ mem_limit: '512m', cpus: 1 });
      }
    });

    it(`${file}: caddy probes its HTTP-to-HTTPS redirect, so a dead Caddy is reported unhealthy`, () => {
      expect((service('caddy').healthcheck as { test?: string[] }).test).toEqual([
        'CMD-SHELL',
        'wget -qO- -S --spider http://localhost/health 2>&1 | grep -qE "301 |308 " || exit 1',
      ]);
    });

    it(`${file}: web keeps its Next.js cache writable, owned by the node user (#1270)`, () => {
      expect(listOf(service('web'), 'tmpfs')).toContain(
        '/app/apps/web/.next/cache:uid=1000,gid=1000',
      );
    });

    it(`${file}: web probes the Next.js server on /dashboard without rendering a page`, () => {
      const test = ((service('web').healthcheck as { test?: string[] }).test ?? []).join(' ');
      expect(test).toContain("fetch('http://127.0.0.1:3000/dashboard',{redirect:'manual'})");
    });

    for (const name of panelServices(file)) {
      it(`${file}: ${name} drops all capabilities and cannot gain privileges`, () => {
        expect(service(name)).toMatchObject({
          cap_drop: ['ALL'],
          security_opt: ['no-new-privileges:true'],
          pids_limit: 256,
          init: true,
        });
      });
    }

    for (const name of ['postgres', 'redis', 'backup']) {
      it(`${file}: ${name} cannot gain privileges through setuid binaries`, () => {
        expect(service(name).security_opt).toEqual(['no-new-privileges:true']);
      });
    }

    it(`${file}: adds back only the capabilities a service needs`, () => {
      const added = Object.fromEntries(
        [...services]
          .filter(([, definition]) => definition.cap_add !== undefined)
          .map(([name, definition]) => [name, listOf(definition, 'cap_add')]),
      );
      expect(added).toEqual({
        api: ['CHOWN'],
        // restic must read the media files, which the api's uid owns (mode 0640/0600).
        backup: ['DAC_READ_SEARCH'],
        caddy: ['NET_BIND_SERVICE'],
        'media-permissions': ['CHOWN', 'DAC_READ_SEARCH', 'FOWNER'],
        // The entrypoint chowns PGDATA and drops to uid 70; `find` must read the
        // data directory on a restart, which needs DAC_READ_SEARCH.
        postgres: ['CHOWN', 'DAC_READ_SEARCH', 'FOWNER', 'SETGID', 'SETUID'],
        // The entrypoint chowns /data and drops to uid 999; restore.sh's root
        // one-off containers need DAC_OVERRIDE to move the dataset aside.
        redis: ['CHOWN', 'DAC_OVERRIDE', 'SETGID', 'SETUID'],
      });
    });

    it(`${file}: only the api and the media-permissions one-shot run as uid 0 (#157)`, () => {
      const root = [...services]
        .filter(([, definition]) => /^0:/.test(String(definition.user ?? '')))
        .map(([name]) => name)
        .sort();
      expect(root).toEqual(['api', 'media-permissions']);
    });

    it(`${file}: bridge-consuming workers keep the panel GID as a non-root user`, () => {
      for (const name of [
        'worker-log-ingest',
        'worker-config-sync',
        'worker-scheduler',
        'worker-metrics-sampler',
      ]) {
        expect(service(name).user, name).toBe('1000:${PANEL_GID:-987}');
      }
    });
  }

  for (const dockerfile of [
    'docker/web.Dockerfile',
    'docker/api.Dockerfile',
    'docker/worker.Dockerfile',
  ]) {
    it(`${dockerfile} runs its runtime stage as the unprivileged node user`, () => {
      const source = readRepoFile(dockerfile);
      const runtime = source.slice(source.lastIndexOf('\nFROM '));
      expect(runtime).toMatch(/\nUSER node\n/);
    });
  }

  it("web starts the standalone server directly, not through corepack (whose pnpm lives in root's home)", () => {
    expect(readRepoFile('docker/web.Dockerfile')).toContain('CMD ["node", "server.js"]');
  });
});

describe('media and journal access without uid 0 (#157)', () => {
  for (const file of DEPLOYMENTS) {
    it(`${file}: worker-media-publisher runs as the node user in the panel group`, () => {
      expect(composeService(file, 'worker-media-publisher').user).toBe('1000:${PANEL_GID:-987}');
    });

    it(`${file}: worker-media-publisher starts only after media-permissions succeeded`, () => {
      expect(composeService(file, 'worker-media-publisher').depends_on).toMatchObject({
        'media-permissions': { condition: 'service_completed_successfully' },
      });
    });

    it(`${file}: media-permissions is a network-less one-shot on the media volume`, () => {
      const oneShot = composeService(file, 'media-permissions');
      expect(oneShot).toMatchObject({
        restart: 'no',
        network_mode: 'none',
        cap_drop: ['ALL'],
        security_opt: ['no-new-privileges:true'],
        read_only: true,
      });
      expect(listOf(oneShot, 'volumes')).toContain('media_data:/var/lib/squad-panel/media');
      expect(environmentOf(oneShot).PANEL_GID).toBe('${PANEL_GID:-987}');
    });

    it(`${file}: media-permissions changes only groups and directory modes, never an owner`, () => {
      // A release that still runs the api and the publisher as uid 0 must keep
      // owning what it wrote, so a rollback keeps working on the migrated tree.
      const script = command(file, 'media-permissions').join('\n');
      expect(script).toContain(
        'find /var/lib/squad-panel/media \\( -type d -o -type f \\) ! -group "$$PANEL_GID" -exec chgrp "$$PANEL_GID" {} +',
      );
      expect(script).toContain(
        'find /var/lib/squad-panel/media -type d ! -perm -g=rwx -exec chmod g+rwx {} +',
      );
      expect(script).not.toMatch(/\bchown\b/);
    });

    it(`${file}: worker-diag-flush reads the journal as the node user through the host's journal group`, () => {
      const diagFlush = composeService(file, 'worker-diag-flush');
      expect(diagFlush.user).toBe('1000:1000');
      expect(diagFlush.group_add).toEqual(['${JOURNAL_GID:-999}']);
      expect(listOf(diagFlush, 'volumes')).toContain('/var/log/journal:/var/log/journal:ro');
    });
  }

  it('.env.example documents JOURNAL_GID next to PANEL_GID', () => {
    expect(readRepoFile('.env.example')).toMatch(/\nPANEL_GID=987\nJOURNAL_GID=999\n/);
  });
});

describe('least-privilege database login (#1250)', () => {
  const APP_URL = 'postgres://${PANEL_DB_USER:-admin}:${PANEL_DB_PASSWORD:-${POSTGRES_PASSWORD}}@';
  const OWNER_URL = 'postgres://admin:${POSTGRES_PASSWORD}@';

  for (const file of DEPLOYMENTS) {
    it(`${file}: the api and workers connect through PANEL_DB_USER, only DDL runners as the owner`, () => {
      const owners: string[] = [];
      for (const [name, definition] of composeServices(file)) {
        const url = environmentOf(definition).DATABASE_URL;
        if (!url) continue;
        if (url.startsWith(OWNER_URL)) owners.push(name);
        else expect(url.startsWith(APP_URL), `${name}: ${url}`).toBe(true);
      }
      expect(owners.sort()).toEqual(['migrator', 'worker-event-partition']);
    });

    it(`${file}: the migrator receives the role it provisions`, () => {
      expect(environment(file, 'migrator')).toMatchObject({
        PANEL_DB_USER: '${PANEL_DB_USER:-}',
        PANEL_DB_PASSWORD: '${PANEL_DB_PASSWORD:-}',
      });
    });
  }

  it('.env.example documents the application login', () => {
    const example = readRepoFile('.env.example');
    expect(example).toMatch(/\nPANEL_DB_USER=\n/);
    expect(example).toMatch(/\nPANEL_DB_PASSWORD=\n/);
  });
});

describe('Discord credentials reach the api (#1318)', () => {
  for (const file of DEPLOYMENTS) {
    it(`${file}: passes DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET and DISCORD_PUBLIC_KEY`, () => {
      const api = environment(file, 'api');
      for (const key of ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_PUBLIC_KEY']) {
        expect(api[key]).toBe(`\${${key}:-}`);
      }
    });
  }

  it('.env.example documents DISCORD_PUBLIC_KEY', () => {
    expect(readRepoFile('.env.example')).toMatch(/\nDISCORD_PUBLIC_KEY=\n/);
  });
});

describe('pinned base images (#1276)', () => {
  const DIGEST = /@sha256:[0-9a-f]{64}$/;

  it('pins every third-party compose image by digest', () => {
    for (const file of DEPLOYMENTS) {
      for (const [name, definition] of composeServices(file)) {
        const image = definition.image as string | undefined;
        // Images built here (squad-panel/*, squad-server) or injected through
        // the release env are not third-party pulls.
        if (!image || image.startsWith('${') || /^squad-(panel\/|server:)/.test(image)) continue;
        expect(image, `${file}: ${name}`).toMatch(DIGEST);
      }
    }
  });

  it('pins every Dockerfile base image by digest', () => {
    for (const dockerfile of [
      'api',
      'caddy-duckdns',
      'depot-init',
      'restic',
      'rnsquadjs',
      'squad-server',
      'web',
      'worker',
    ]) {
      const source = readRepoFile(`docker/${dockerfile}.Dockerfile`);
      const stages = new Set([...source.matchAll(/^FROM \S+ AS (\S+)$/gm)].map((m) => m[1]));
      for (const [, image] of source.matchAll(/^FROM (\S+)/gm)) {
        if (image && stages.has(image)) continue;
        expect(image, `docker/${dockerfile}.Dockerfile`).toMatch(DIGEST);
      }
    }
  });

  it('builds Caddy with a released DuckDNS module, not whatever HEAD is', () => {
    expect(readRepoFile('docker/caddy-duckdns.Dockerfile')).toMatch(
      /xcaddy build --with github\.com\/caddy-dns\/duckdns@v\d+\.\d+\.\d+\n/,
    );
  });

  it('lets Dependabot propose digest updates for Dockerfiles and compose files', () => {
    const dependabot = readRepoFile('.github/dependabot.yml');
    expect(dependabot).toMatch(/package-ecosystem: "docker"\n {4}directory: "\/docker"/);
    expect(dependabot).toMatch(/package-ecosystem: "docker-compose"\n {4}directory: "\/docker"/);
  });
});
