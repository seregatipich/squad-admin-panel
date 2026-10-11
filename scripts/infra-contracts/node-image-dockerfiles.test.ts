import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Contract for the three Node images — docker/api.Dockerfile,
 * docker/web.Dockerfile and docker/worker.Dockerfile — which every `dev` push
 * rebuilds before it can deploy the stand:
 *
 * - Install layers are keyed on the manifests alone. The web and worker
 *   Dockerfiles used to copy sources before `pnpm install`, so any source
 *   change reinstalled the workspace.
 * - The runtime is a clean production install plus build output, never the
 *   build tree. The runtime stages used to `COPY --from=builder /app /app` and
 *   then run `pnpm install --prod` in place: the copy put every devDependency
 *   (Playwright, Vitest, Biome, Turbo, tsx, …) in a lower layer (#252), and the
 *   in-place prune left them installed as well.
 * - One turbo run builds the app with its workspace packages, instead of one
 *   sequential RUN per package.
 * - The web runtime is Next's `output: 'standalone'` trace, not a production
 *   install: it is the one image without a `prod-deps` stage.
 */

const REPO_ROOT = resolve(__dirname, '../..');

/** Logical instructions: continuation lines joined, whitespace collapsed, comments dropped. */
function instructions(block: string): string[] {
  return block
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

/**
 * Slices a named build stage (`FROM ... AS <name>`) out of a multi-stage
 * Dockerfile, from its `FROM` line up to (but not including) the next `FROM`
 * line or end of file — the line-based, no-parser-dependency idiom of the
 * compose contract tests.
 */
function stage(dockerfile: string, name: string): string[] {
  const lines = dockerfile.split('\n');
  const startPattern = new RegExp(`^FROM\\s+\\S+\\s+AS\\s+${name}\\s*$`, 'i');
  const start = lines.findIndex((line) => startPattern.test(line.trim()));
  if (start === -1) throw new Error(`stage "${name}" not found`);
  const next = lines.findIndex((line, i) => i > start && /^FROM\s+/i.test(line.trim()));
  return instructions(lines.slice(start, next === -1 ? lines.length : next).join('\n'));
}

const copies = (stageInstructions: string[]) =>
  stageInstructions.filter((line) => /^(COPY|ADD)\s/i.test(line));

const IMAGES = [
  { path: 'docker/api.Dockerfile', filter: '@squad/api...', standalone: false },
  { path: 'docker/web.Dockerfile', filter: '@squad/web...', standalone: true },
  { path: 'docker/worker.Dockerfile', filter: '"./apps/workers/*"', standalone: false },
] as const;

describe.each(IMAGES)('$path', ({ path, filter, standalone }) => {
  const dockerfile = readFileSync(resolve(REPO_ROOT, path), 'utf-8');

  it('collects the lockfile and every package.json without copying sources', () => {
    const manifests = stage(dockerfile, 'manifests');
    expect(copies(manifests)).toEqual([]);
    const collect = manifests.find((line) => line.startsWith('RUN '));
    expect(collect).toContain('--mount=type=bind,target=/context');
    expect(collect).toContain('cp pnpm-lock.yaml pnpm-workspace.yaml /app/');
    expect(collect).toContain('-name package.json');
  });

  it.each(standalone ? ['deps'] : ['deps', 'prod-deps'])(
    'keys the %s install on the manifests alone',
    (name) => {
      const install = stage(dockerfile, name);
      expect(copies(install)).toEqual(['COPY --from=manifests /app/ ./']);
      expect(
        install.filter((line) => line.includes('pnpm install --frozen-lockfile')),
      ).toHaveLength(1);
    },
  );

  it.skipIf(standalone)(
    'ships a clean production install and the build output, never the build tree',
    () => {
      const prodInstall = stage(dockerfile, 'prod-deps').find((line) =>
        line.includes('pnpm install'),
      );
      expect(prodInstall).toContain('pnpm install --frozen-lockfile --prod --offline');
      // Offline from the store the build stage downloaded, so it cannot drift from it.
      expect(prodInstall).toContain('--mount=type=bind,from=deps,source=/pnpm/store');
      expect(copies(stage(dockerfile, 'runtime'))).toEqual([
        'COPY --from=prod-deps /app /app',
        'COPY --from=builder /out /app',
      ]);
    },
  );

  it('builds with a single turbo run', () => {
    const builder = stage(dockerfile, 'builder');
    const builds = builder.filter((line) => /\bbuild\b/.test(line) && line.startsWith('RUN '));
    expect(builds).toHaveLength(1);
    expect(builds[0]).toContain(`pnpm turbo run build --filter=${filter}`);
    expect(builder.some((line) => /pnpm (--\S+ )*--filter \S+ build/.test(line))).toBe(false);
  });
});

describe('docker/web.Dockerfile standalone runtime', () => {
  const dockerfile = readFileSync(resolve(REPO_ROOT, 'docker/web.Dockerfile'), 'utf-8');
  const nextConfig = readFileSync(resolve(REPO_ROOT, 'apps/web/next.config.mjs'), 'utf-8');

  it('never re-owns /app in a RUN, which duplicated the whole tree into a second layer', () => {
    expect(dockerfile).not.toMatch(/\bchown\s+-R\b/);
  });

  it('has no production install stage: the traced standalone output is the runtime', () => {
    expect(dockerfile).not.toMatch(/AS prod-deps/i);
    expect(copies(stage(dockerfile, 'runtime'))).toEqual([
      'COPY --from=builder --chown=node:node /out /app',
    ]);
  });

  it('traces from the workspace root so the pnpm store and package dists are included', () => {
    expect(nextConfig).toContain("output: 'standalone'");
    expect(nextConfig).toContain("outputFileTracingRoot: fileURLToPath(new URL('../..'");
  });

  it('adds what the standalone output leaves out: .next/static and public/', () => {
    const collect = stage(dockerfile, 'builder').find((line) => line.includes('/out/')) ?? '';
    expect(collect).toContain('cp -a apps/web/.next/standalone/. /out/');
    expect(collect).toContain('apps/web/.next/static');
    expect(collect).toContain('apps/web/public');
  });

  it('binds to every interface, because Docker sets HOSTNAME to the container id', () => {
    expect(stage(dockerfile, 'runtime')).toContain('ENV HOSTNAME=0.0.0.0');
  });
});

describe.each([
  { path: 'docker/api.Dockerfile', turbo: 'squad-api-turbo' },
  { path: 'docker/web.Dockerfile', turbo: 'squad-web-turbo' },
  { path: 'docker/worker.Dockerfile', turbo: 'squad-workers-turbo' },
])('$path build caches', ({ path, turbo }) => {
  const builder = stage(readFileSync(resolve(REPO_ROOT, path), 'utf-8'), 'builder');
  const build = builder.find((line) => line.includes('pnpm turbo run build')) ?? '';

  it("keeps turbo's cache in a BuildKit cache mount instead of switching it off", () => {
    expect(build).toContain(`--mount=type=cache,id=${turbo},target=/turbo-cache`);
    expect(build).toContain('--cache=local:rw --cache-dir=/turbo-cache');
    expect(build).not.toContain('--cache=local:,remote:');
  });
});

describe('docker/worker.Dockerfile builder inputs', () => {
  const root = (relative: string) => resolve(REPO_ROOT, relative);
  const manifest = (dir: string) =>
    JSON.parse(readFileSync(root(`${dir}/package.json`), 'utf-8')) as {
      dependencies?: Record<string, string>;
    };

  /** Workspace packages (directories under packages/) the workers need, transitively. */
  function workerPackageClosure(): string[] {
    const byName = new Map(
      readdirSync(root('packages'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => [`@squad/${entry.name}`, `packages/${entry.name}`]),
    );
    const pending = readdirSync(root('apps/workers'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
      .map((entry) => `apps/workers/${entry.name}`);
    const closure = new Set<string>();
    for (const dir of pending) {
      for (const name of Object.keys(manifest(dir).dependencies ?? {})) {
        const packageDir = byName.get(name);
        if (packageDir && !closure.has(packageDir)) {
          closure.add(packageDir);
          pending.push(packageDir);
        }
      }
    }
    return [...closure].sort();
  }

  it('copies exactly the workspace packages the workers depend on, not all of packages/', () => {
    const builder = stage(readFileSync(root('docker/worker.Dockerfile'), 'utf-8'), 'builder');
    const copied = copies(builder)
      .map((line) => /^COPY (packages\/[a-z-]+) packages\/[a-z-]+$/.exec(line)?.[1])
      .filter((dir): dir is string => dir !== undefined)
      .sort();
    expect(copied).toEqual(workerPackageClosure());
    expect(copies(builder)).not.toContain('COPY packages packages');
  });
});

describe.each(IMAGES)('$path runtime toolchain', ({ path }) => {
  const dockerfile = readFileSync(resolve(REPO_ROOT, path), 'utf-8');
  const runtime = stage(dockerfile, 'runtime');
  const nodeImage = /^FROM (node:\S+@sha256:[0-9a-f]{64}) AS base$/im.exec(dockerfile)?.[1];

  it('starts from the same pinned Node image as base, not from base itself', () => {
    expect(nodeImage).toBeDefined();
    expect(runtime[0]).toBe(`FROM ${nodeImage} AS runtime`);
  });

  it('ships no package manager: npm is removed, and no pnpm or corepack runs', () => {
    expect(runtime.some((line) => line.includes('rm -rf /usr/local/lib/node_modules/npm'))).toBe(
      true,
    );
    expect(runtime.filter((line) => /\b(pnpm|corepack)\b/.test(line))).toEqual([]);
  });

  it('strips setuid and setgid bits', () => {
    expect(runtime.some((line) => line.includes('find / -xdev -perm /6000'))).toBe(true);
  });
});

describe.each(['docker/api.Dockerfile', 'docker/worker.Dockerfile'])(
  '%s prod-deps trimming',
  (path) => {
    const install =
      stage(readFileSync(resolve(REPO_ROOT, path), 'utf-8'), 'prod-deps').find((line) =>
        line.includes('pnpm install'),
      ) ?? '';

    it("deletes dependencies' source maps and ssh2's test fixtures in the install layer", () => {
      expect(install).toContain("-path '*/node_modules/*/ssh2/test'");
      expect(install).toContain("-path '*/node_modules/*' -name '*.map' -delete");
    });

    it("keeps the panel's own maps, which live outside node_modules, for --enable-source-maps", () => {
      expect(install).not.toMatch(/find \/app -type f -name '\*\.map'/);
    });
  },
);

describe('docker/web.Dockerfile build caches', () => {
  it("keeps Next's webpack cache in a BuildKit cache mount", () => {
    const builder = stage(
      readFileSync(resolve(REPO_ROOT, 'docker/web.Dockerfile'), 'utf-8'),
      'builder',
    );
    const build = builder.find((line) => line.includes('pnpm turbo run build')) ?? '';
    expect(build).toContain(
      '--mount=type=cache,id=squad-web-next,target=/app/apps/web/.next/cache',
    );
  });
});

describe('runtime paths the compose files depend on', () => {
  const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), 'utf-8');

  it('api: dist/index.js, plus the migrator entry and the migrations it reads', () => {
    const dockerfile = read('docker/api.Dockerfile');
    const collect = stage(dockerfile, 'builder').find((line) => line.includes('/out/'));
    // compose runs the migrator from /app/packages/db as `node dist/migrate.js`,
    // which reads ./drizzle.
    expect(collect).toContain('packages/*/dist');
    expect(collect).toContain('packages/db/drizzle');
    expect(collect).toContain('apps/api/dist');
    const runtime = stage(dockerfile, 'runtime');
    expect(runtime).toContain('WORKDIR /app/apps/api');
    expect(runtime).toContain('CMD ["node", "--enable-source-maps", "dist/index.js"]');
  });

  it('web: the standalone server, its static chunks, and public/ with Monaco', () => {
    const dockerfile = read('docker/web.Dockerfile');
    const collect = stage(dockerfile, 'builder').find((line) => line.includes('/out/'));
    // The standalone output is built with the webpack cache mounted into
    // .next/cache; the copy of it into /out is what gets dropped.
    expect(collect).toContain('rm -rf /out/apps/web/.next/cache');
    expect(collect).toContain('apps/web/.next/standalone');
    expect(collect).toContain('apps/web/.next/static');
    // public/monaco is vendored at build time (apps/web/scripts/sync-monaco.mjs).
    expect(collect).toContain('apps/web/public');
    const runtime = stage(dockerfile, 'runtime');
    // compose mounts the Next cache tmpfs at /app/apps/web/.next/cache.
    expect(runtime).toContain('WORKDIR /app/apps/web');
    // Started directly as the node user, not through corepack's pnpm (#47).
    expect(runtime).toContain('CMD ["node", "server.js"]');
  });

  it('workers: every worker dist, selected by WORKER, exiting 64 without it', () => {
    const dockerfile = read('docker/worker.Dockerfile');
    const collect = stage(dockerfile, 'builder').find((line) => line.includes('/out/'));
    expect(collect).toContain('apps/workers/*/dist');
    expect(collect).toContain('packages/*/dist');
    const runtime = stage(dockerfile, 'runtime');
    const cmd = runtime.find((line) => line.startsWith('CMD '));
    expect(cmd).toContain('exit 64');
    expect(cmd).toContain('/app/apps/workers/$WORKER');
    expect(cmd).toContain('dist/index.js');
  });
});
