import type { RouteOptions } from 'fastify';

const API_PREFIX_SEGMENTS = ['api', 'v1'];

/** Path segments of `url` below `/api/v1`, with `:param` and `*` segments named `by_<param>`. */
function resourceSegments(url: string): string[] {
  const segments = url.split('/').filter(Boolean);
  const isVersioned = API_PREFIX_SEGMENTS.every((prefix, index) => segments[index] === prefix);
  const resource = isVersioned ? segments.slice(API_PREFIX_SEGMENTS.length) : segments;
  return resource.map((segment) => (segment.startsWith(':') ? `by_${segment.slice(1)}` : segment));
}

/**
 * Fastify `onRoute` hook that fills in the OpenAPI metadata a route did not
 * declare, so the generated spec has no untagged or unnamed operation:
 *
 * - `tags`: the first path segment below `/api/v1` (`/api/v1/servers/:id` → `servers`);
 * - `summary`: `<METHOD> <url>`;
 * - `operationId`: `<method>_<path>` in snake case with parameters as
 *   `by_<param>` (`get_servers_by_id`), unique per method and URL.
 *
 * A value the route set itself is never replaced. Hidden routes (Swagger UI's
 * own) and `HEAD` routes are left alone: `@fastify/swagger` derives the latter
 * from the `GET` operation.
 *
 * Register it before `@fastify/swagger`: hooks run in registration order and
 * the plugin reads the schema when its own hook fires.
 *
 * @param route - The route options Fastify is about to register; mutated in place.
 */
export function addOpenApiDefaults(route: RouteOptions): void {
  const methods = [route.method].flat();
  const [method] = methods;
  if (method === undefined || method === 'HEAD' || route.schema?.hide === true) return;

  const resource = resourceSegments(route.url);
  const defaults: Record<string, unknown> = {
    tags: [resource[0] ?? 'root'],
    summary: `${methods.join('|')} ${route.url}`,
  };
  if (methods.length === 1) {
    const path = resource.join('_').replace(/[^a-zA-Z0-9_]+/g, '_');
    defaults.operationId = [method.toLowerCase(), path].filter(Boolean).join('_');
  }

  const schema: Record<string, unknown> = { ...route.schema };
  for (const [key, value] of Object.entries(defaults)) {
    if (schema[key] === undefined) schema[key] = value;
  }
  route.schema = schema;
}
