#!/usr/bin/env node
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: dotenv-style references, expanded by expandReferences
/**
 * `pnpm dev:app` — the web dev server, configured from the repository `.env` and
 * pointed at garnison-backend through `API_URL` (the panel has no backend of its own).
 *
 * Environment resolution, lowest to highest precedence:
 *
 *   1. `.env` (optional)
 *   2. the defaults below (`PANEL_PUBLIC_URL` follows the dev server's port)
 *   3. `.env.local` (optional, gitignored)
 *   4. variables already set in the shell
 *
 * `${NAME}` and `${NAME:-fallback}` references in values are expanded against the
 * final result, so `.env.local` can reuse `${POSTGRES_PASSWORD}` from `.env`.
 * Node's own `--env-file` is not used: it does not expand references.
 *
 * Usage: `node scripts/dev-app.mjs [--print]`. `--print` prints the resolved
 * settings (passwords masked) and exits without starting anything.
 *
 * @module scripts/dev-app
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Settings the dev server needs. Raw strings, so they are expanded together with the files'
 * values and a `.env.local` that overrides `WEB_PORT` moves `APP_ORIGIN` with it. `API_URL`
 * has no default: it names the garnison-backend the developer works against.
 */
const HOST_DEFAULTS = {
  WEB_PORT: '3000',
  APP_ORIGIN: 'http://localhost:${WEB_PORT}',
};

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * Reads a dotenv file with Node's parser.
 *
 * @param file - Absolute path.
 * @returns The parsed variables, or `null` when the file does not exist.
 */
function readEnvFile(file) {
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : null;
}

/**
 * Expands `${NAME}` / `${NAME:-fallback}` in every value of `raw`.
 *
 * @param raw - Unexpanded variables.
 * @param shell - The calling environment. A non-empty value there wins over
 *   `raw` and is taken literally; it is also the source for names `raw` does not
 *   define (for example `HOME`).
 * @returns The same keys with every reference replaced; an unset or empty name
 *   becomes its fallback, or the empty string.
 * @throws If values reference each other in a cycle.
 */
export function expandReferences(raw, shell = {}) {
  const resolved = {};
  const visiting = new Set();
  const lookup = (name) => {
    if (shell[name]) return shell[name];
    if (!(name in raw)) return '';
    if (name in resolved) return resolved[name];
    if (visiting.has(name)) throw new Error(`circular reference through ${name}`);
    visiting.add(name);
    resolved[name] = raw[name].replace(REFERENCE, (_match, ref, fallback) => {
      const value = lookup(ref);
      return value === '' ? (fallback ?? '') : value;
    });
    visiting.delete(name);
    return resolved[name];
  };
  for (const name of Object.keys(raw)) lookup(name);
  return Object.fromEntries(Object.keys(raw).map((name) => [name, lookup(name)]));
}

/**
 * Resolves the environment `dev:app` gives its child processes.
 *
 * @param options.rootDir - Repository root holding `.env` and `.env.local`.
 * @param options.shell - The calling shell's environment; its non-empty values win over both files.
 * @returns `files` (the dotenv files that were read), `overrides` (the variables
 *   to add on top of `shell`) and `webPort`.
 */
export function resolveDevEnvironment({ rootDir = ROOT_DIR, shell = process.env } = {}) {
  const dotenv = readEnvFile(path.join(rootDir, '.env'));
  const local = readEnvFile(path.join(rootDir, '.env.local'));
  const overrides = expandReferences({ ...dotenv, ...HOST_DEFAULTS, ...local }, shell);
  return {
    files: [dotenv && '.env', local && '.env.local'].filter(Boolean),
    overrides,
    webPort: overrides.WEB_PORT,
  };
}

/**
 * Names the settings the dev server cannot work without that are still blank.
 *
 * @param overrides - The resolved variables.
 * @returns The names to fill in `.env` or `.env.local`; empty when nothing is missing.
 */
export function missingSettings(overrides) {
  return ['API_URL'].filter((name) => !overrides[name]);
}

/**
 * Summarises what the process will use.
 *
 * @param resolved - The result of {@link resolveDevEnvironment}.
 * @returns A JSON-serialisable object.
 */
export function describeResolved({ files, overrides, webPort }) {
  return {
    files,
    web: `http://localhost:${webPort}`,
    API_URL: overrides.API_URL,
    APP_ORIGIN: overrides.APP_ORIGIN,
  };
}

function main(argv) {
  const resolved = resolveDevEnvironment();
  const missing = missingSettings(resolved.overrides);
  if (missing.length > 0) {
    console.error(
      `dev:app: set ${missing.join(', ')} in .env or .env.local (see .env.example): the URL of garnison-backend.`,
    );
    return 1;
  }
  console.log(JSON.stringify(describeResolved(resolved), null, 2));
  if (argv.includes('--print')) return 0;

  const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const child = spawn(pnpmBin, ['--filter', '@squad/web', 'dev'], {
    cwd: ROOT_DIR,
    env: { ...process.env, ...resolved.overrides, PORT: resolved.webPort },
    stdio: 'inherit',
    // Windows needs a shell to spawn .cmd batch files (otherwise spawn EINVAL).
    shell: process.platform === 'win32',
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code) => process.exit(code ?? 1));
  return null;
}

// Node resolves symlinks in import.meta.url (macOS /var → /private/var), so the
// entry path has to be resolved the same way before comparing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const status = main(process.argv.slice(2));
  if (status !== null) process.exit(status);
}
