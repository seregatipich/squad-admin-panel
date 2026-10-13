import { readRepoFile } from './compose-model';

/**
 * docker/Caddyfile serves both deployments: the panel routes live once, in the
 * `(panel)` snippet, and CADDY_PROFILE picks the `(install-sites)` or
 * `(stand-sites)` snippet that imports it. The infra-contract tests check
 * those snippets as text (Caddyfile syntax, tab-indented).
 */

export const CADDYFILE = 'docker/Caddyfile';

export function caddyfileSource(): string {
  return readRepoFile(CADDYFILE);
}

/** The body of the top-level `(NAME) { ... }` snippet, without its braces. */
export function caddySnippet(name: string): string {
  const source = caddyfileSource();
  const header = `\n(${name}) {\n`;
  const start = source.indexOf(header);
  if (start === -1) throw new Error(`no (${name}) snippet in ${CADDYFILE}`);
  const end = source.indexOf('\n}\n', start);
  return source.slice(start + header.length, end + 1);
}

/** The body of the site block for ADDRESS inside a sites snippet (one tab deep). */
export function caddySite(snippet: string, address: string): string {
  const body = caddySnippet(snippet);
  const header = `\t${address} {\n`;
  const start = body.indexOf(header);
  if (start === -1) throw new Error(`no ${address} site in (${snippet})`);
  const end = body.indexOf('\n\t}\n', start);
  return body.slice(start + header.length, end + 1);
}
