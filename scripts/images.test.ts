/**
 * Invariants of the images built from `infrastructure/docker/*.Dockerfile` that the image build itself would
 * not catch:
 *
 * - supply chain (#48, #1276): every base image is pinned by digest, the Caddy DuckDNS module
 *   by version, and the SteamCMD bootstrap is checksum-verified;
 * - every image the panel builds is labelled `panel.preserve=true`, which the bridge's
 *   `docker_prune` filters on: an unlabelled image is deleted while unused (#45);
 * - the Node runtimes run as the unprivileged node user, without a package manager or
 *   setuid binaries, and the rnsquadjs sidecar (third-party code on the host network) ships
 *   only what upstream executes (#75);
 * - the api, web and worker Dockerfiles keep their install and build stages equal, so a bake of the
 *   release builds the shared packages once instead of once per image, and each runtime copies
 *   only its own part of that build;
 * - the api and worker images install `--prod`, so every package they run declares each
 *   package its source imports at run time under `dependencies` — a devDependency is missing
 *   there and the container exits with ERR_MODULE_NOT_FOUND.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import ts from 'typescript';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');
const DOCKERFILES = readdirSync(path.join(REPOSITORY_ROOT, 'infrastructure/docker'))
  .filter((name) => name.endsWith('.Dockerfile'))
  .map((name) => `infrastructure/docker/${name}`);
const NODE_IMAGES = [
  'infrastructure/docker/api.Dockerfile',
  'infrastructure/docker/web.Dockerfile',
  'infrastructure/docker/worker.Dockerfile',
];

function read(relativePath: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8');
}

/** Instructions of the last build stage: continuation lines joined, comments dropped. */
function finalStage(dockerfile: string): string[] {
  const lines = dockerfile
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  return lines.slice(lines.findLastIndex((line) => /^FROM\s/i.test(line)));
}

/**
 * Instructions of every named build stage (`FROM … AS <name>`), continuation lines joined and
 * comments dropped, keyed by stage name. BuildKit merges stages whose instructions and inputs are
 * equal, so equal entries across Dockerfiles run once in a bake of several images.
 */
function buildStages(dockerfile: string): Map<string, string[]> {
  const lines = dockerfile
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  const stages = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of lines) {
    const from = /^FROM \S+ AS (\S+)$/i.exec(line);
    if (from?.[1]) {
      current = [line];
      stages.set(from[1], current);
    } else if (/^FROM\s/i.test(line)) {
      current = undefined;
    } else {
      current?.push(line);
    }
  }
  return stages;
}

describe('Dockerfiles', () => {
  it('finds the panel images', () => {
    assert.ok(DOCKERFILES.length >= 8, DOCKERFILES.join(', '));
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

    it(`${file} labels its final image panel.preserve=true so docker_prune spares it`, () => {
      const labels = finalStage(source)
        .filter((line) => /^LABEL\s/i.test(line))
        .join(' ');
      assert.match(labels, /(^|\s)panel\.preserve=true(\s|$)/);
    });
  }

  it('the bridge prune spares the images labelled panel.preserve=true', () => {
    assert.ok(
      read('apps/bridge/internal/runner/docker.go').includes(
        '"--filter", "label!=panel.preserve=true"',
      ),
    );
  });

  it('builds Caddy with a released DuckDNS module and verifies the SteamCMD download', () => {
    const modules = [
      ...read('infrastructure/docker/caddy-duckdns.Dockerfile').matchAll(/--with\s+(\S+)/g),
    ];
    assert.ok(modules.length > 0);
    for (const [, module] of modules) assert.match(module ?? '', /@v\d+\.\d+\.\d+$/);

    const depot = read('infrastructure/docker/depot-init.Dockerfile');
    assert.match(depot, /sha256sum -c/);
    assert.doesNotMatch(depot, /curl[^|\n]*\|\s*tar/);
  });

  for (const file of NODE_IMAGES) {
    it(`${file} runs as node, without npm or setuid binaries`, () => {
      const runtime = finalStage(read(file));
      assert.ok(runtime.includes('USER node'));
      assert.ok(runtime.some((line) => line.includes('rm -rf /usr/local/lib/node_modules/npm')));
      assert.ok(runtime.some((line) => line.includes('find / -xdev -perm /6000')));
    });
  }

  it('the api, web and worker images share their build stages instruction for instruction', () => {
    const shared = ['base', 'manifests', 'deps', 'builder'];
    const [first, ...rest] = NODE_IMAGES.map((file) => {
      const stages = buildStages(read(file));
      return Object.fromEntries(shared.map((name) => [name, stages.get(name)]));
    });
    for (const name of shared) assert.ok(first?.[name]?.length, `stage ${name} is missing`);
    for (const [index, stages] of rest.entries()) {
      assert.deepEqual(stages, first, `${NODE_IMAGES[index + 1]} differs from ${NODE_IMAGES[0]}`);
    }
  });

  it('each Node runtime copies only its own part of the shared build output', () => {
    const parts: Record<string, string> = {
      'infrastructure/docker/api.Dockerfile': 'api',
      'infrastructure/docker/web.Dockerfile': 'web',
      'infrastructure/docker/worker.Dockerfile': 'workers',
    };
    for (const file of NODE_IMAGES) {
      const copies = finalStage(read(file))
        .filter((line) => line.startsWith('COPY --from=builder'))
        .map((line) => /--from=builder (?:--chown=\S+ )?(\S+) \/app$/.exec(line)?.[1]);
      assert.deepEqual(copies, [`/out/${parts[file]}`], file);
    }
  });

  it('the api image gets the dist of every workspace package it depends on, and no other', () => {
    const packageDirectories = new Map(
      readdirSync(path.join(REPOSITORY_ROOT, 'packages')).map((directory) => [
        (JSON.parse(read(`packages/${directory}/package.json`)) as { name: string }).name,
        directory,
      ]),
    );
    const closure = new Set<string>();
    const visit = (manifest: string) => {
      const { dependencies = {} } = JSON.parse(read(manifest)) as {
        dependencies?: Record<string, string>;
      };
      for (const name of Object.keys(dependencies)) {
        const directory = packageDirectories.get(name);
        if (!directory || closure.has(directory)) continue;
        closure.add(directory);
        visit(`packages/${directory}/package.json`);
      }
    };
    visit('apps/api/package.json');

    const builder = buildStages(read('infrastructure/docker/api.Dockerfile')).get('builder') ?? [];
    const copy = /cp -a --parents (.*?) \/out\/api\//.exec(builder.join(' '))?.[1] ?? '';
    const copied = [...copy.matchAll(/packages\/([^/\s]+)\/dist/g)].map((match) => match[1]);
    assert.deepEqual(copied.sort(), [...closure].sort());
  });

  it('labels the api and worker images as reading their secret files, and starts none through an entrypoint script', () => {
    for (const file of NODE_IMAGES) {
      const runtime = finalStage(read(file));
      const labelled = runtime.includes('LABEL panel.secret-files=true');
      assert.equal(labelled, file !== 'infrastructure/docker/web.Dockerfile', file);
      assert.equal(
        runtime.find((line) => line.startsWith('ENTRYPOINT')),
        undefined,
        file,
      );
    }
  });

  it('builds one workers image for every deployment: the worker is chosen at run time, never by a build argument', () => {
    const runtime = finalStage(read('infrastructure/docker/worker.Dockerfile'));
    assert.deepEqual(
      runtime.filter((line) => /^(ARG|ENV) WORKER\b/.test(line)),
      [],
    );
    assert.ok(
      runtime.some((line) => line.startsWith('CMD') && line.includes('dist/$WORKER/index.js')),
    );
  });

  it('the rnsquadjs runtime copies only lib/, node_modules/ and package.json of upstream', () => {
    const copied = finalStage(read('infrastructure/docker/rnsquadjs.Dockerfile'))
      .map((line) => /^COPY --from=upstream (\S+)/.exec(line)?.[1])
      .filter((source): source is string => source?.startsWith('/src') ?? false)
      .sort();
    assert.deepEqual(copied, ['/src/lib', '/src/node_modules', '/src/package.json']);
  });
});

/** Module specifiers that survive compilation: everything but type-only imports. */
function runtimeSpecifiers(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      !node.importClause?.isTypeOnly &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

/** The installed package a bare specifier loads, or null for relative paths and builtins. */
function packageNameOf(specifier: string): string | null {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return null;
  if (specifier.startsWith('node:') || builtinModules.includes(specifier)) return null;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? null);
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    if (!/\.(ts|mts|js|mjs)$/.test(entry.name)) return [];
    if (/\.test\.[mc]?[jt]s$|\.d\.ts$/.test(entry.name)) return [];
    return [file];
  });
}

describe('image runtime dependencies', () => {
  it('keeps value imports, re-exports and import(), and drops what verbatimModuleSyntax erases', () => {
    const text = [
      "import { a } from 'value-import';",
      "import { type T } from 'inline-type-import';",
      "import 'side-effect';",
      "export { b } from 'value-reexport';",
      "const lazy = await import('dynamic-import');",
      "import type { U } from 'type-import';",
      "export type { V } from 'type-reexport';",
      "/** @throws {import('zod').ZodError} */",
      "type Lazy = import('import-type-node').Thing;",
    ].join('\n');
    assert.deepEqual(runtimeSpecifiers('probe.ts', text), [
      'value-import',
      // verbatimModuleSyntax emits `import {} from 'inline-type-import'`.
      'inline-type-import',
      'side-effect',
      'value-reexport',
      'dynamic-import',
    ]);
    assert.equal(packageNameOf('drizzle-orm/postgres-js'), 'drizzle-orm');
    assert.equal(packageNameOf('@squad/db/schema'), '@squad/db');
    assert.equal(packageNameOf('crypto'), null);
  });

  it('every package the api and worker images run declares its runtime imports as dependencies', () => {
    // apps/web is not scanned: Next.js bundles its server code.
    const directories = [
      'apps/api',
      ...readdirSync(path.join(REPOSITORY_ROOT, 'packages')).map((name) => `packages/${name}`),
      'apps/workers',
    ].filter(
      (directory) =>
        existsSync(path.join(REPOSITORY_ROOT, directory, 'package.json')) &&
        existsSync(path.join(REPOSITORY_ROOT, directory, 'src')),
    );
    let scannedImports = 0;
    const undeclared: string[] = [];
    for (const directory of directories) {
      const manifest = JSON.parse(read(`${directory}/package.json`)) as {
        name: string;
        dependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      const declared = new Set([
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.optionalDependencies ?? {}),
      ]);
      for (const file of sourceFiles(path.join(REPOSITORY_ROOT, directory, 'src'))) {
        for (const specifier of runtimeSpecifiers(file, readFileSync(file, 'utf8'))) {
          const name = packageNameOf(specifier);
          if (!name || name === manifest.name) continue;
          scannedImports += 1;
          if (!declared.has(name)) {
            undeclared.push(`${directory}: ${name} (${path.relative(REPOSITORY_ROOT, file)})`);
          }
        }
      }
    }
    assert.ok(directories.includes('apps/api') && scannedImports > 100, 'the scan found nothing');
    assert.deepEqual([...new Set(undeclared)], []);
  });
});
