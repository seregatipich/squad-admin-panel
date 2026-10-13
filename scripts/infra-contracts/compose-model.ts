import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parse } from 'yaml';

/**
 * The effective services of a deployment's compose file, as the infra-contract
 * tests check them. docker/compose.yml (an install) and docker/compose.stand.yml
 * (the dev stand) take every service from docker/compose.base.yml through
 * `extends` and add what differs, so neither file's text alone says what a
 * service runs with. This resolves `extends` the way Compose merges the keys
 * these files use: mappings (environment, healthcheck, depends_on, build) merge
 * key by key, scalars are replaced. Compose merges some sequences instead of
 * replacing them (volumes by target, ports), so a sequence set on both sides
 * is rejected rather than guessed at; keep each list in one of the two files.
 * Values stay uninterpolated (`${VAR:?message}` as written).
 */

export const REPO_ROOT = resolve(import.meta.dirname, '../..');

/** The compose files a deployment runs: an install, and the dev stand. */
export const DEPLOYMENTS = ['docker/compose.yml', 'docker/compose.stand.yml'] as const;

/** The file both deployments extend. */
export const BASE_FILE = 'docker/compose.base.yml';

export type Service = Record<string, unknown>;

interface ComposeDocument {
  services?: Record<string, Service>;
  volumes?: Record<string, unknown>;
}

/** Reads a file relative to the repository root. */
export function readRepoFile(file: string): string {
  return readFileSync(resolve(REPO_ROOT, file), 'utf-8');
}

/**
 * Parses a compose file (YAML merge keys resolved), relative to the repository
 * root. The files share their fragments through many aliases, more than the
 * parser's default guard against alias bombs allows; they are repository files.
 */
export function composeDocument(file: string): ComposeDocument {
  return parse(readRepoFile(file), { merge: true, maxAliasCount: -1 }) as ComposeDocument;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function merge(base: unknown, override: unknown, path: string): unknown {
  if (isMapping(base) && isMapping(override)) {
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(override)) {
      merged[key] = key in base ? merge(base[key], value, `${path}.${key}`) : value;
    }
    return merged;
  }
  if (Array.isArray(base) && Array.isArray(override)) {
    throw new Error(`${path}: a list set in both the extended and the extending service`);
  }
  return override;
}

const resolvedServices = new Map<string, Map<string, Service>>();

/**
 * The services of FILE with every `extends` resolved, keyed by name. Resolved
 * once per file and shared between callers, which must not modify it.
 */
export function composeServices(file: string): Map<string, Service> {
  const cached = resolvedServices.get(file);
  if (cached) return cached;
  const services = new Map<string, Service>();
  resolvedServices.set(file, services);
  for (const [name, service] of Object.entries(composeDocument(file).services ?? {})) {
    const { extends: extended, ...own } = service;
    if (!extended) {
      services.set(name, own);
      continue;
    }
    const { file: baseFile, service: baseName } = extended as { file: string; service: string };
    const basePath = relative(REPO_ROOT, resolve(REPO_ROOT, dirname(file), baseFile));
    const base = composeServices(basePath).get(baseName);
    if (!base) throw new Error(`${file}: ${name} extends ${baseName}, which ${basePath} lacks`);
    services.set(name, merge(base, own, `${file}: ${name}`) as Service);
  }
  return services;
}

/** One effective service of FILE; throws when it is not defined. */
export function composeService(file: string, name: string): Service {
  const service = composeServices(file).get(name);
  if (!service) throw new Error(`service ${name} not found in ${file}`);
  return service;
}

/** A service's environment as a name → value map, whichever form it is written in. */
export function environmentOf(service: Service): Record<string, string> {
  const raw = service.environment ?? {};
  if (!Array.isArray(raw)) {
    return Object.fromEntries(
      Object.entries(raw as Record<string, unknown>).map(([key, value]) => [key, String(value)]),
    );
  }
  return Object.fromEntries(
    (raw as string[]).map((entry) => {
      const [key = '', ...rest] = entry.split('=');
      return [key, rest.join('=')];
    }),
  );
}

/** A service's string list (cap_add, volumes, tmpfs, ...), empty when unset. */
export function listOf(service: Service, key: string): string[] {
  const value = service[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${key} is not a list`);
  return value.map(String);
}
