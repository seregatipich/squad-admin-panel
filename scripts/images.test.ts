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

  it('starts the api and worker images through the secret loader, and only those', () => {
    for (const file of NODE_IMAGES) {
      const runtime = finalStage(read(file));
      const copied = runtime.some((line) =>
        line.endsWith(
          'infrastructure/docker/load-secrets-entrypoint.sh /usr/local/bin/load-secrets',
        ),
      );
      const entrypoint = runtime.find((line) => line.startsWith('ENTRYPOINT'));
      if (file === 'infrastructure/docker/web.Dockerfile') {
        assert.equal(copied, false, file);
        assert.equal(entrypoint, undefined, file);
        continue;
      }
      assert.ok(copied, file);
      assert.ok(
        runtime.some((line) => /^COPY --chmod=0?755 /.test(line)),
        file,
      );
      assert.equal(entrypoint, 'ENTRYPOINT ["/usr/local/bin/load-secrets"]', file);
    }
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
