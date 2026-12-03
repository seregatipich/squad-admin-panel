// biome-ignore-all lint/suspicious/noTemplateCurlyInString: dotenv references under test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
// @ts-expect-error -- plain ESM script with no declaration file; tsx runs it as is.
import { expandReferences, missingSettings, resolveDevEnvironment } from './dev-app.mjs';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const roots: string[] = [];

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** Creates a temporary repository root holding the given dotenv files. */
function rootWith(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'dev-app-'));
  roots.push(root);
  for (const [name, content] of Object.entries(files))
    writeFileSync(path.join(root, name), content);
  return root;
}

const BACKEND_ENV = 'API_URL=https://garnison.example\n';

describe('expandReferences', () => {
  it('replaces references, applies :- fallbacks and resolves chains', () => {
    const raw = { A: 'x', B: '${A}-${C:-fallback}', D: '${B}!' };
    assert.deepEqual(expandReferences(raw), { A: 'x', B: 'x-fallback', D: 'x-fallback!' });
  });

  it('takes a non-empty shell value literally and ahead of the file value', () => {
    const raw = { A: 'file', B: 'uses-${A}' };
    // A shell value that happens to contain a reference must not be expanded.
    const result = expandReferences(raw, { A: 'shell-${B}' });
    assert.deepEqual(result, { A: 'shell-${B}', B: 'uses-shell-${B}' });
  });

  it('treats an empty shell value as unset', () => {
    assert.deepEqual(expandReferences({ A: 'file' }, { A: '' }), { A: 'file' });
  });

  it('rejects circular references', () => {
    assert.throws(() => expandReferences({ A: '${B}', B: '${A}' }), /circular reference/);
  });
});

describe('resolveDevEnvironment', () => {
  it('runs the web dev server on 3000 with its public origin following the port', () => {
    const result = resolveDevEnvironment({ rootDir: rootWith({ '.env': BACKEND_ENV }), shell: {} });

    assert.deepEqual(result.files, ['.env']);
    assert.equal(result.webPort, '3000');
    assert.equal(result.overrides.API_URL, 'https://garnison.example');
    assert.equal(result.overrides.APP_ORIGIN, 'http://localhost:3000');
  });

  it('lets .env.local override .env, with references expanded against both', () => {
    const local = [
      'WEB_PORT=4000',
      'API_URL=${API_HOST}/api',
      'API_HOST=http://127.0.0.1:8080',
      '',
    ].join('\n');
    const result = resolveDevEnvironment({
      rootDir: rootWith({ '.env': BACKEND_ENV, '.env.local': local }),
      shell: {},
    });

    assert.deepEqual(result.files, ['.env', '.env.local']);
    assert.equal(result.webPort, '4000');
    assert.equal(result.overrides.APP_ORIGIN, 'http://localhost:4000');
    assert.equal(result.overrides.API_URL, 'http://127.0.0.1:8080/api');
  });

  it('lets variables already set in the shell win over both files', () => {
    const result = resolveDevEnvironment({
      rootDir: rootWith({ '.env': BACKEND_ENV, '.env.local': 'WEB_PORT=4000\n' }),
      shell: { WEB_PORT: '5000', API_URL: 'http://localhost:9999' },
    });

    assert.equal(result.webPort, '5000');
    assert.equal(result.overrides.APP_ORIGIN, 'http://localhost:5000');
    assert.equal(result.overrides.API_URL, 'http://localhost:9999');
  });

  it('works without any dotenv file', () => {
    const result = resolveDevEnvironment({ rootDir: rootWith({}), shell: {} });

    assert.deepEqual(result.files, []);
    assert.equal(result.webPort, '3000');
  });
});

describe('missingSettings', () => {
  it('is empty once API_URL is set', () => {
    const { overrides } = resolveDevEnvironment({
      rootDir: rootWith({ '.env': BACKEND_ENV }),
      shell: {},
    });
    assert.deepEqual(missingSettings(overrides), []);
  });

  it('names API_URL when nothing sets it', () => {
    const { overrides } = resolveDevEnvironment({ rootDir: rootWith({}), shell: {} });
    assert.deepEqual(missingSettings(overrides), ['API_URL']);
  });
});

describe('dev:app command line', () => {
  function runPrint(files: Record<string, string>, env: NodeJS.ProcessEnv = {}) {
    const root = rootWith(files);
    mkdirSync(path.join(root, 'scripts'));
    copyFileSync(
      path.join(REPOSITORY_ROOT, 'scripts/dev-app.mjs'),
      path.join(root, 'scripts/dev-app.mjs'),
    );
    return spawnSync(process.execPath, [path.join(root, 'scripts/dev-app.mjs'), '--print'], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
    });
  }

  it('prints the resolved settings and starts nothing', () => {
    const result = runPrint({ '.env': BACKEND_ENV });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      files: ['.env'],
      web: 'http://localhost:3000',
      API_URL: 'https://garnison.example',
      APP_ORIGIN: 'http://localhost:3000',
    });
  });

  it('fails naming API_URL when no file or shell variable sets it', () => {
    const result = runPrint({});

    assert.equal(result.status, 1);
    assert.match(result.stderr, /set API_URL in \.env or \.env\.local/);
  });
});

describe('dev:app wiring', () => {
  const readJson = (file: string) =>
    JSON.parse(readFileSync(path.join(REPOSITORY_ROOT, file), 'utf8')) as {
      scripts: Record<string, string>;
    };

  it('exposes dev and dev:app as the launcher and keeps the turbo fan-out as dev:all', () => {
    const { scripts } = readJson('package.json');

    assert.equal(scripts['dev:app'], 'node scripts/dev-app.mjs');
    assert.equal(scripts.dev, 'node scripts/dev-app.mjs');
    assert.equal(scripts['dev:all'], 'turbo run dev --parallel');
  });

  it('lets PORT move the web dev server: next dev reads PORT itself and no script hard-codes one', () => {
    const dev = readJson('apps/web/package.json').scripts.dev ?? '';
    assert.match(dev, /next dev --webpack/);
    assert.doesNotMatch(dev, /--port/);
  });
});
