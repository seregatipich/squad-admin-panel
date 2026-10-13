import { describe, expect, it } from 'vitest';
import { CADDYFILE, caddySite, caddySnippet } from './caddyfile';

/**
 * The panel's routes (the `(panel)` snippet of docker/Caddyfile, which every
 * deployment's panel site imports) write an access log. Public flows carry
 * bearer credentials in the URL (the one-time upload token as `?token=` and
 * `/upload/<token>`, the appeal tracking token as `/appeal/<token>` and
 * `/api/v1/public/appeals/<token>`), so the `filter` log encoder must mask them
 * in `request>uri` and in the `Referer` header a page sends with its own API
 * calls. The API masks the same values in its logs (`apps/api/src/lib/logger.ts`).
 *
 * The regexps are Go (RE2) syntax; the ones used here are the common subset, so
 * the `(?i)` prefix is translated to the JS `i` flag to exercise them.
 */

function fieldRedaction(source: string, field: string): (value: string) => string {
  const line = source.split('\n').find((l) => l.trim().startsWith(`${field} regexp `));
  if (!line) throw new Error(`no \`${field} regexp\` filter found`);
  const match = line.match(/regexp "(.+)" "(.+)"\s*$/);
  if (!match?.[1] || !match[2]) throw new Error(`cannot parse the ${field} filter: ${line}`);
  const replacement = match[2];
  const pattern = new RegExp(match[1].replace(/^\(\?i\)/, ''), 'gi');
  return (value) => value.replace(pattern, replacement);
}

describe(`${CADDYFILE} panel access log`, () => {
  const panel = caddySnippet('panel');
  const redactUri = fieldRedaction(panel, 'request>uri');
  const redactReferer = fieldRedaction(panel, 'request>headers>Referer');

  it.each([
    ['install-sites', '{$APP_DOMAIN:admin.localhost}, https://{$APP_IP:127.0.0.1}'],
    ['stand-sites', '{$APP_DOMAIN}'],
  ])('is the log of the panel site in (%s)', (snippet, address) => {
    expect(caddySite(snippet, address)).toMatch(/^\t\timport panel$/m);
  });

  it('wraps the json encoder of the panel site in a filter', () => {
    expect(panel).toMatch(/format filter \{\n\t\t\twrap json\n/);
  });

  it.each([
    ['/api/v1/public/media?token=secret&x=1', '/api/v1/public/media?token=[REDACTED]&x=1'],
    ['/api/v1/public/media?x=1&token=secret', '/api/v1/public/media?x=1&token=[REDACTED]'],
    ['/upload/secret?a=b', '/upload/[REDACTED]?a=b'],
    ['/appeal/secret', '/appeal/[REDACTED]'],
    ['/api/v1/public/appeals/secret', '/api/v1/public/appeals/[REDACTED]'],
    ['/api/v1/public/appeals', '/api/v1/public/appeals'],
    ['/api/v1/servers?limit=5', '/api/v1/servers?limit=5'],
  ])('masks %s in request>uri', (uri, expected) => {
    expect(redactUri(uri)).toBe(expected);
  });

  it.each([
    ['https://panel.test/upload/secret', 'https://panel.test/upload/[REDACTED]'],
    ['https://panel.test/appeal/secret?x=1', 'https://panel.test/appeal/[REDACTED]?x=1'],
    ['https://panel.test/p?token=secret', 'https://panel.test/p?token=[REDACTED]'],
    ['https://panel.test/servers/1', 'https://panel.test/servers/1'],
  ])('masks %s in the Referer header', (referer, expected) => {
    expect(redactReferer(referer)).toBe(expected);
  });
});
