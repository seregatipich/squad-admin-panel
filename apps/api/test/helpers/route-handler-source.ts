/**
 * Source-level view of a single route: the text of one handler, so a CI guard can ask what that
 * route does rather than what its whole module does.
 */

const ROUTE_REGISTRATION = /\n\s*(?:fast|app)\.(?:get|post|put|patch|delete)\(/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Returns the source of the handler registered for `method url`: from its registration call up to
 * the next route registration in the same file (or the end of the file).
 *
 * @param fileSources - Source text of each file of the route module, one entry per file. Files are
 *   searched separately so a handler's text never runs into the next file.
 * @param method - HTTP method, any case.
 * @param url - The route's full path exactly as written in the source.
 * @returns The handler text, or `null` when no file registers that route.
 */
export function routeHandlerSource(
  fileSources: readonly string[],
  method: string,
  url: string,
): string | null {
  const registration = new RegExp(`\\.${method.toLowerCase()}\\(\\s*['"]${escapeRegExp(url)}['"]`);
  for (const source of fileSources) {
    const start = source.search(registration);
    if (start < 0) continue;
    const rest = source.slice(start + 1);
    const next = rest.search(ROUTE_REGISTRATION);
    return next < 0 ? rest : rest.slice(0, next);
  }
  return null;
}
