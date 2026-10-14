/**
 * Keeps the workers independent although they share one package: a file under
 * `src/<a>/` may import from its own worker, from `src/_shared/` and from
 * packages, never from `src/<b>/`. Code two workers need belongs in a workspace
 * package such as `@squad/worker-kit`.
 *
 * It also pins the layout the image and the test runner rely on: every worker
 * has `src/<worker>/index.ts` (built to `dist/<worker>/index.js`, the path the
 * workers image runs) and a Vitest project of the same name in `vitest.config.ts`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../vitest.config.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(PACKAGE_ROOT, 'src');
const SHARED_DIRECTORY = '_shared';
const IMPORT_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bexport\s+\*\s+from\s*)['"]([^'"]+)['"]/g;

/** Directories directly under `src/` that are workers (everything but `_shared`). */
function workerDirectories(): string[] {
  return readdirSync(SRC, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== SHARED_DIRECTORY)
    .map((entry) => entry.name)
    .sort();
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(absolute);
    return entry.name.endsWith('.ts') ? [absolute] : [];
  });
}

/**
 * Relative imports of `file` that leave its worker's directory for another one
 * under `src/`, or leave `src/` altogether.
 *
 * @param file - Absolute path of a file under `src/<worker>/`.
 * @param source - The file's text.
 * @returns `<file>: <specifier>` for every offending import.
 */
function crossWorkerImports(file: string, source: string): string[] {
  const owner = path.relative(SRC, file).split(path.sep)[0];
  const offenders: string[] = [];
  for (const [, specifier] of source.matchAll(IMPORT_SPECIFIER)) {
    if (!specifier?.startsWith('.')) continue;
    const target = path.relative(SRC, path.resolve(path.dirname(file), specifier));
    const targetTop = target.split(path.sep)[0];
    const allowed =
      !target.startsWith('..') && (targetTop === owner || targetTop === SHARED_DIRECTORY);
    if (!allowed) offenders.push(`${path.relative(PACKAGE_ROOT, file)}: ${specifier}`);
  }
  return offenders;
}

function projectNames(): string[] {
  return (config.test?.projects ?? []).map((project) => {
    const name = typeof project === 'object' && 'test' in project ? project.test?.name : undefined;
    return typeof name === 'string' ? name : '';
  });
}

describe('worker boundaries', () => {
  it('flags an import from another worker and one that leaves src/', () => {
    const file = path.join(SRC, 'rcon', 'supervisor', 'x.ts');
    const source = [
      "import { a } from './own.js';",
      "import { b } from '../../log-ingest/publish.js';",
      "import { c } from '../../_shared/util.js';",
      "export * from '../../../test/rcon/fixture.js';",
      "const d = await import('../../discord/index.js');",
      "import { e } from '@squad/worker-kit';",
    ].join('\n');
    expect(crossWorkerImports(file, source)).toEqual([
      'src/rcon/supervisor/x.ts: ../../log-ingest/publish.js',
      'src/rcon/supervisor/x.ts: ../../../test/rcon/fixture.js',
      'src/rcon/supervisor/x.ts: ../../discord/index.js',
    ]);
  });

  it('no worker imports from another worker', () => {
    const offenders = workerDirectories().flatMap((worker) =>
      sourceFiles(path.join(SRC, worker)).flatMap((file) =>
        crossWorkerImports(file, readFileSync(file, 'utf8')),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it('every worker has an entry point, a test directory and a Vitest project', () => {
    const workers = workerDirectories();
    expect(workers.length).toBeGreaterThan(0);
    expect(workers.filter((worker) => !existsSync(path.join(SRC, worker, 'index.ts')))).toEqual([]);
    expect(
      workers.filter((worker) => !existsSync(path.join(PACKAGE_ROOT, 'test', worker))),
    ).toEqual([]);
    const projects = new Set(projectNames());
    expect(workers.filter((worker) => !projects.has(worker))).toEqual([]);
  });
});
