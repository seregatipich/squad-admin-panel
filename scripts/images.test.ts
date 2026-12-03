/**
 * Invariants of the images built from `infrastructure/docker/*.Dockerfile` that the image build itself would
 * not catch:
 *
 * - supply chain: every base image is pinned by digest and the Caddy DuckDNS module by version;
 * - every image the panel builds is labelled `panel.preserve=true`, so the stand's image prune
 *   (`--filter label!=panel.preserve=true`) keeps the previous release for a rollback;
 * - the web runtime runs as the unprivileged node user, without a package manager or setuid
 *   binaries, and copies only the standalone server out of the build stage;
 * - the web build installs and builds the web app's workspace closure and nothing else: the panel
 *   has no backend, so no api, worker, database or bridge package may reach the image.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');
const DOCKERFILES = readdirSync(path.join(REPOSITORY_ROOT, 'infrastructure/docker'))
  .filter((name) => name.endsWith('.Dockerfile'))
  .map((name) => `infrastructure/docker/${name}`);
const WEB_DOCKERFILE = 'infrastructure/docker/web.Dockerfile';

function read(relativePath: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8');
}

/** Instructions of the last build stage: continuation lines joined, comments dropped. */
function finalStage(dockerfile: string): string[] {
  const lines = dockerfile
    .replace(/\\n/g, ' ')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  return lines.slice(lines.findLastIndex((line) => /^FROM\s/i.test(line)));
}

describe('Dockerfiles', () => {
  it('finds the panel images', () => {
    assert.deepEqual(DOCKERFILES.sort(), [
      'infrastructure/docker/caddy-duckdns.Dockerfile',
      WEB_DOCKERFILE,
    ]);
  });

  for (const file of DOCKERFILES) {
    const source = read(file);

    it(`${file} builds FROM digest-pinned bases`, () => {
      const stages = new Set([...source.matchAll(/^FROM \S+ AS (\S+)$/gm)].map((m) => m[1]));
      for (const [, image] of source.matchAll(/^FROM (\S+)/gm)) {
        if (image && stages.has(image)) continue;
        assert.match(image ?? '', /@sha256:[0-9a-f]{64}$/);
      }
    });

    it(`${file} labels its final image panel.preserve=true so the image prune spares it`, () => {
      const labels = finalStage(source)
        .filter((line) => /^LABEL\s/i.test(line))
        .join(' ');
      assert.match(labels, /(^|\s)panel\.preserve=true(\s|$)/);
    });
  }

  it('builds Caddy with a released DuckDNS module', () => {
    const modules = [
      ...read('infrastructure/docker/caddy-duckdns.Dockerfile').matchAll(/--with\s+(\S+)/g),
    ];
    assert.ok(modules.length > 0);
    for (const [, module] of modules) assert.match(module ?? '', /@v\d+\.\d+\.\d+$/);
  });

  it('the web runtime runs as node, without npm or setuid binaries', () => {
    const runtime = finalStage(read(WEB_DOCKERFILE));
    assert.ok(runtime.includes('USER node'));
    assert.ok(runtime.some((line) => line.includes('rm -rf /usr/local/lib/node_modules/npm')));
    assert.ok(runtime.some((line) => line.includes('find / -xdev -perm /6000')));
    assert.equal(
      runtime.find((line) => line.startsWith('ENTRYPOINT')),
      undefined,
    );
  });

  it('the web runtime copies only the standalone server out of the build stage', () => {
    const copies = finalStage(read(WEB_DOCKERFILE))
      .filter((line) => line.startsWith('COPY --from=builder'))
      .map((line) => /--from=builder (?:--chown=\S+ )?(\S+) \/app$/.exec(line)?.[1]);
    assert.deepEqual(copies, ['/out/web']);
  });

  it('the web build touches the web app and its workspace packages only', () => {
    const source = read(WEB_DOCKERFILE);
    const copied = [...source.matchAll(/^COPY ((?:apps|packages)\/\S+) /gm)].map((m) => m[1]);
    const webManifest = JSON.parse(read('apps/web/package.json')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const workspaceDependencies = Object.keys({
      ...webManifest.dependencies,
      ...webManifest.devDependencies,
    })
      .filter((name) => name.startsWith('@squad/'))
      .map((name) => `packages/${name.slice('@squad/'.length)}`);
    assert.deepEqual(
      [...(copied as string[])].sort(),
      ['apps/web', ...workspaceDependencies].sort(),
    );
    assert.doesNotMatch(
      source,
      /apps\/(api|workers|bridge)|packages\/(db|worker-kit|bridge-client)/,
    );
  });
});
