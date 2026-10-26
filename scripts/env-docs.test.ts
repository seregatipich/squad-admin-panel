/**
 * Every environment variable the production code reads must be documented somewhere under
 * `docs/` (or in `.env.example`/README), so a new `process.env.X` cannot ship without telling
 * the operator it exists. Test-only and tooling variables are listed in {@link NOT_OPERATOR_FACING}.
 * The reverse holds too: a variable in an `environment-variables.md` or component `configuration.md`
 * table must be read by code, a compose file or a script, so a removed setting cannot stay documented.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_ROOTS = ['apps', 'packages', 'infrastructure/docker/rnsquadjs/plugins', 'scripts'];
const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  '.next',
  '.turbo',
  'coverage',
  'test',
  'e2e',
]);

/** Variables set by the runtime or the test runners, not by an operator. */
const NOT_OPERATOR_FACING = new Set([
  'CI',
  'HOME',
  'HOSTNAME',
  'NEXT_RUNTIME',
  'NODE_OPTIONS',
  'PATH',
  'PLAYWRIGHT_BASE_URL',
  'PORT',
  'PWD',
  'TZ',
  'VITEST_MAX_FORKS',
]);

const ENV_READ =
  /(?:process\.env|\benv)\.([A-Z][A-Z0-9_]{2,})|(?:process\.env|\benv)\[['"]([A-Z][A-Z0-9_]{2,})['"]\]/g;
/** `KEY: z.string()...` in a zod environment schema. */
const ZOD_ENV_KEY = /^\s+([A-Z][A-Z0-9_]{3,}):\s*z\./gm;

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (SKIPPED_DIRECTORIES.has(entry)) continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(ts|tsx|mjs)$/.test(entry) && !/\.(test|spec|d)\.[cm]?tsx?$/.test(entry)) {
      files.push(path);
    }
  }
  return files;
}

function markdownFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return markdownFiles(path);
    return entry.name.endsWith('.md') ? [path] : [];
  });
}

/** Drops block and line comments, so an example in a docstring is not mistaken for a read. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** Variable name to the first file that reads it. */
function variablesRead(): Map<string, string> {
  const found = new Map<string, string>();
  for (const root of SOURCE_ROOTS) {
    for (const file of sourceFiles(join(ROOT, root))) {
      const source = withoutComments(readFileSync(file, 'utf8'));
      for (const match of source.matchAll(ENV_READ)) {
        const name = match[1] ?? match[2];
        if (name && !found.has(name)) found.set(name, relative(ROOT, file));
      }
      if (/(?:^|\/)(?:config|env)[\w.-]*\.ts$/.test(file)) {
        for (const match of source.matchAll(ZOD_ENV_KEY)) {
          if (match[1] && !found.has(match[1])) found.set(match[1], relative(ROOT, file));
        }
      }
    }
  }
  return found;
}

/** Directories whose files may consume a variable: code, compose files, Dockerfiles and scripts. */
const CONSUMER_ROOTS = ['apps', 'packages', 'infrastructure', 'scripts'];
const CONSUMER_FILE =
  /\.(ts|tsx|mjs|go|sh|ya?ml)$|(?:^|\/)(?:Dockerfile[\w.]*|[\w.]*\.Dockerfile|Caddyfile[\w.]*)$/;
const NOT_CONSUMER_DIRECTORIES = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage']);
const TEST_FILE = /\.(test|spec)\.[cm]?tsx?$|_test\.go$|(?:^|\/)test-[\w-]+\.sh$/;

/** Every file that may read a variable, test files excluded: a test alone does not make a variable real. */
function consumerSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (NOT_CONSUMER_DIRECTORIES.has(entry.name)) return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'test' || entry.name === 'e2e' ? [] : consumerSources(path);
    }
    if (!CONSUMER_FILE.test(path) || TEST_FILE.test(path)) return [];
    const source = readFileSync(path, 'utf8');
    return [
      /\.(ts|tsx|mjs|go)$/.test(path) ? withoutComments(source) : source.replace(/^\s*#.*$/gm, ''),
    ];
  });
}

/** Variable names in the first column of every markdown table row, for example `| `A` / `B` | ...`. */
function documentedVariables(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => {
      const firstCell = line.split('|')[1] ?? '';
      return [...firstCell.matchAll(/`([A-Z][A-Z0-9_]{2,})`/g)].map((match) => match[1] as string);
    });
}

describe('environment variable documentation', () => {
  it('documents every variable the code reads', () => {
    const documentation = [
      ...markdownFiles(join(ROOT, 'docs')),
      join(ROOT, 'README.md'),
      join(ROOT, '.env.example'),
    ]
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');

    const read = variablesRead();
    assert.ok(read.size > 40, `the scan found only ${read.size} variables, it is broken`);

    const undocumented = [...read]
      .filter(([name]) => !NOT_OPERATOR_FACING.has(name))
      .filter(([name]) => !new RegExp(`\\b${name}\\b`).test(documentation))
      .map(([name, file]) => `${name} (read in ${file})`);

    assert.deepEqual(
      undocumented,
      [],
      'add each to docs/operations/environment-variables.md (or the worker configuration.md)',
    );
  });

  it('has a row in environment-variables.md for every variable of .env.example', () => {
    const table = readFileSync(join(ROOT, 'docs/operations/environment-variables.md'), 'utf8');
    const listed = [
      ...readFileSync(join(ROOT, '.env.example'), 'utf8').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm),
    ]
      .map((match) => match[1] as string)
      .filter((name) => !new RegExp(`\\b${name}\\b`).test(table));

    assert.deepEqual(listed, []);
  });

  it('documents only variables that something reads', () => {
    const documentationFiles = [
      join(ROOT, 'docs/operations/environment-variables.md'),
      ...markdownFiles(join(ROOT, 'docs/components')).filter((file) =>
        file.endsWith('configuration.md'),
      ),
    ];
    const sources = CONSUMER_ROOTS.flatMap((root) => consumerSources(join(ROOT, root))).join('\n');
    assert.ok(sources.length > 100_000, 'the scan found almost no source, it is broken');

    const unread = documentationFiles.flatMap((file) =>
      documentedVariables(file)
        .filter((name) => !NOT_OPERATOR_FACING.has(name))
        .filter((name) => !new RegExp(`\\b${name}\\b`).test(sources))
        .map((name) => `${name} (documented in ${relative(ROOT, file)})`),
    );

    assert.deepEqual(
      unread,
      [],
      'remove the row, or fix the name: a documented variable that no code, compose file or script reads has no effect',
    );
  });
});
