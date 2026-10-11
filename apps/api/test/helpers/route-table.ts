/**
 * The API's route table, built without a database, Redis or bridge.
 *
 * The table comes from `registerRoutes()` — the single registration list `server.ts` and the
 * integration harness use — one route module at a time, so every route is attributed to its
 * source file. The decorations routes touch at registration are inert stand-ins.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Fastify, { type FastifyInstance, type FastifyPluginAsync, type RouteOptions } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Directory holding the route modules. */
export const routesDir = path.resolve(here, '..', '..', 'src', 'routes');

/** One registered route. */
export interface RouteRecord {
  method: string;
  url: string;
  config: Record<string, unknown>;
  /** Whether the route is a websocket route (`websocket: true` on the route options). */
  websocket: boolean;
  /** The route's schema as registered, after any `onRoute` hooks passed to {@link collectRoutes}. */
  schema: Record<string, unknown>;
  /** Route module file name under src/routes/. */
  file: string;
}

/** Route module file names in `registerRoutes()` order, read from routes/index.ts. */
export function registeredRouteFiles(): string[] {
  const source = readFileSync(path.join(routesDir, 'index.ts'), 'utf8');
  const identToFile = new Map<string, string>();
  for (const match of source.matchAll(/^import (\w+) from '\.\/([\w-]+)\.js';$/gm)) {
    if (match[1] && match[2]) identToFile.set(match[1], `${match[2]}.ts`);
  }
  const files: string[] = [];
  for (const match of source.matchAll(/await app\.register\((\w+)\);/g)) {
    const file = match[1] ? identToFile.get(match[1]) : undefined;
    if (file) files.push(file);
  }
  return files;
}

/** A stand-in for every decoration: any property read or call yields itself. */
const inert: object = new Proxy(() => undefined, {
  get: (_target, prop) => (prop === 'then' ? undefined : inert),
  apply: () => inert,
});

/**
 * A chainable, awaitable no-op standing in for `app.db`: route modules that
 * seed rows while registering (issues.ts → `ensureSystemIssueLabels`) resolve
 * every query chain to an empty result instead of needing a live database.
 */
function inertDb(): unknown {
  return new Proxy(() => undefined, {
    get: (_target, prop) =>
      prop === 'then' ? (resolve: (value: unknown[]) => void) => resolve([]) : inertDb(),
    apply: () => inertDb(),
  });
}

/**
 * Registers every route module on its own Fastify instance and records the routes.
 *
 * @param options.onRoute - An `onRoute` hook installed before the recording one, so a hook under
 *   test (one that edits the route options) is reflected in the records.
 * @returns One record per method and URL, in `registerRoutes()` order.
 */
export async function collectRoutes(
  options: { onRoute?: (route: RouteOptions) => void } = {},
): Promise<RouteRecord[]> {
  const rows: RouteRecord[] = [];
  for (const file of registeredRouteFiles()) {
    const app: FastifyInstance = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('db', inertDb() as never);
    for (const name of [
      'redis',
      'bridge',
      'liveBus',
      'config',
      'encryptionKey',
      'diag',
      'makeBridgeClient',
      'installProgress',
      'statusReconciler',
    ]) {
      app.decorate(name, inert);
    }
    if (options.onRoute) app.addHook('onRoute', options.onRoute);
    app.addHook('onRoute', (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const m of methods) {
        rows.push({
          method: String(m).toUpperCase(),
          url: route.url,
          config: (route.config ?? {}) as Record<string, unknown>,
          websocket: (route as { websocket?: boolean }).websocket === true,
          schema: (route.schema ?? {}) as Record<string, unknown>,
          file,
        });
      }
    });
    const mod = (await import(/* @vite-ignore */ path.join(routesDir, file))) as {
      default: FastifyPluginAsync;
    };
    await app.register(mod.default);
    await app.ready();
    await app.close();
  }
  return rows;
}
