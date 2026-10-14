import { isValidIpOrCidr } from './ip-cidr.js';

/**
 * Peers whose `X-Forwarded-For` the API believes when `TRUST_PROXY` is unset:
 * loopback (`pnpm dev:app`, a host-side proxy) and the private ranges the
 * compose network and its Caddy container live in. Anything else, including a
 * client that reaches the API directly, is the client itself, so a spoofed
 * `X-Forwarded-For` from outside changes nothing.
 */
export const DEFAULT_TRUST_PROXY = 'loopback,uniquelocal';

const TRUST_KEYWORDS: ReadonlySet<string> = new Set(['loopback', 'linklocal', 'uniquelocal']);

/**
 * A value Fastify's `trustProxy` option accepts, as {@link parseTrustProxy} produces it: a peer
 * list, no trust at all, or a predicate over `(peer address, hop index from the socket)`.
 */
export type TrustProxySetting = false | string | ((address: string, hop: number) => boolean);

/**
 * Whether `value` is a valid `TRUST_PROXY`; the config schema's check.
 *
 * @param value - The raw environment value; blank or unset means the default.
 */
export function isValidTrustProxy(value: string | undefined): boolean {
  try {
    parseTrustProxy(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Turns the `TRUST_PROXY` environment value into Fastify's `trustProxy` option.
 *
 * - blank or unset: {@link DEFAULT_TRUST_PROXY};
 * - `false` or `none`: trust no peer, `req.ip` is always the socket address;
 * - a whole number N: trust the N nearest hops (`1` for exactly one proxy
 *   in front of the API), whatever their addresses;
 * - otherwise a comma-separated list of peers to trust: the keywords
 *   `loopback`, `linklocal`, `uniquelocal`, IP addresses and CIDR blocks.
 *
 * `true` is refused: it trusts every hop, so any client could write its own
 * address into the audit log and dodge the per-IP rate limits.
 *
 * @param value - The raw environment value.
 * @returns The option to hand to `Fastify({ trustProxy })`.
 * @throws {Error} The value is `true`, or a list entry is not a keyword, address or CIDR.
 * @see https://fastify.dev/docs/latest/Reference/Server/#trustproxy
 */
export function parseTrustProxy(value: string | undefined): TrustProxySetting {
  const text = (value ?? '').trim();
  if (text === '') return DEFAULT_TRUST_PROXY;
  if (text === 'false' || text === 'none') return false;
  if (text === 'true') {
    throw new Error('TRUST_PROXY=true trusts every hop; list the proxy peers instead');
  }
  if (/^\d+$/.test(text)) {
    const hops = Number(text);
    return hops === 0 ? false : (_address, hop) => hop < hops;
  }

  const entries = text.split(',').map((entry) => entry.trim());
  for (const entry of entries) {
    if (!TRUST_KEYWORDS.has(entry) && !isValidIpOrCidr(entry)) {
      throw new Error(
        `TRUST_PROXY entry "${entry}" is not loopback, linklocal, uniquelocal, an IP or a CIDR`,
      );
    }
  }
  return entries.join(',');
}
