/**
 * BANIP-1: validation and matching for `banned_ip_rules` patterns.
 *
 * A pattern is a bare IPv4/IPv6 address (`203.0.113.7`, `2001:db8::1`) or a
 * CIDR (`203.0.113.0/24`, `2001:db8::/32`). Matching is pure bigint math so
 * worker-log-ingest needs no dependency and Postgres stays out of the hot
 * path — the worker caches compiled rules and tests `player.connected`
 * payloads in-process.
 *
 * Both families are supported; an IPv4 address never matches an IPv6 rule and
 * vice versa (mixed-family numerics differ in width).
 */

export const BANNED_IP_PATTERN_MAX = 64;

/** One parsed rule pattern: address range [network, network + size) in bigint space. */
export interface ParsedIpPattern {
  /** 4 or 32 — the octet/nibble group width of the address family. */
  family: 4 | 6;
  /** First address of the range (the CIDR network, or the bare address). */
  network: bigint;
  /** Last address of the range, inclusive. */
  broadcast: bigint;
}

const IPV4_SEGMENT = /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/;
const IPV4_BITS = 32n;
const IPV6_BITS = 128n;

function parseIpv4(text: string): bigint | null {
  const m = IPV4_SEGMENT.exec(text);
  if (!m) return null;
  let value = 0n;
  for (let i = 1; i <= 4; i++) {
    const segment = m[i];
    if (segment === undefined) return null;
    const octet = Number(segment);
    if (octet > 255) return null;
    // Reject octets with a leading zero ("01") — inet rejects them too, and
    // accepting them would split one address into two textual forms.
    if (segment.length > 1 && segment.startsWith('0')) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

/** Parses an IPv6 literal (RFC 4291, `::` compression allowed) into a 128-bit bigint. */
function parseIpv6(text: string): bigint | null {
  const doubleColon = text.indexOf('::');
  if (doubleColon !== text.lastIndexOf('::')) return null; // at most one ::
  const [head = '', tail = ''] =
    doubleColon === -1 ? [text, ''] : [text.slice(0, doubleColon), text.slice(doubleColon + 2)];
  const headParts = head === '' ? [] : head.split(':');
  const tailParts = tail === '' ? [] : tail.split(':');
  if (
    headParts
      .concat(tailParts)
      .some((part) => part === '' || part.length > 4 || !/^[0-9a-fA-F]+$/.test(part))
  ) {
    return null;
  }
  const groups = headParts.length + tailParts.length;
  if (doubleColon === -1 && groups !== 8) return null;
  if (doubleColon !== -1 && groups > 7) return null;
  const zeros = 8 - groups;
  const parts = [...headParts, ...Array<string>(zeros).fill('0'), ...tailParts];
  let value = 0n;
  for (const part of parts) {
    value = (value << 16n) | BigInt(parseInt(part, 16));
  }
  return value;
}

/** Parses a bare IPv4 or IPv6 address; `null` when the text is neither. */
export function parseIpAddress(text: string): { family: 4 | 6; value: bigint } | null {
  const v4 = parseIpv4(text);
  if (v4 !== null) return { family: 4, value: v4 };
  const v6 = parseIpv6(text);
  if (v6 !== null) return { family: 6, value: v6 };
  return null;
}

/**
 * Parses a rule pattern: bare address or `address/prefix`. `null` on any
 * deviation (bad octet, `::` twice, out-of-range prefix, mixed family).
 */
export function parseIpPattern(pattern: string): ParsedIpPattern | null {
  const trimmed = pattern.trim();
  if (trimmed.length === 0 || trimmed.length > BANNED_IP_PATTERN_MAX) return null;
  const slash = trimmed.indexOf('/');
  if (slash !== trimmed.lastIndexOf('/')) return null;
  const addrText = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const addr = parseIpAddress(addrText);
  if (!addr) return null;
  const bits = addr.family === 4 ? IPV4_BITS : IPV6_BITS;
  let prefix = bits;
  if (slash !== -1) {
    const prefixText = trimmed.slice(slash + 1);
    if (!/^\d{1,3}$/.test(prefixText)) return null;
    prefix = BigInt(prefixText);
    if (prefix > bits) return null;
  }
  const hostBits = bits - prefix;
  const mask = hostBits === 0n ? 0n : (1n << hostBits) - 1n;
  const network = addr.value & ~mask;
  return { family: addr.family, network, broadcast: network | mask };
}

/**
 * True when `ip` (a bare address) falls inside the parsed pattern's range.
 * A malformed IP or a family mismatch is simply not a match — the connect
 * pipeline treats both as "no rule hit".
 */
export function ipMatchesPattern(ip: string, pattern: ParsedIpPattern): boolean {
  const addr = parseIpAddress(ip.trim());
  if (!addr || addr.family !== pattern.family) return false;
  return addr.value >= pattern.network && addr.value <= pattern.broadcast;
}

const KICK_MESSAGE_MAX_CHARS = 280;
const KICK_REASON_MAX_CHARS = 120;

/**
 * RU+EN kick message shown to a player kicked by a banned-IP rule,
 * interpolating the rule's reason. Shared by worker-log-ingest (rule
 * enforcement) and the API's "бан по IP" bulk subject (immediate kick).
 */
export function buildBannedIpKickMessage(reason: string | null): string {
  const clean = reason
    ? reason
        .replace(/[\r\n\0]+/g, ' ')
        .trim()
        .slice(0, KICK_REASON_MAX_CHARS)
    : '';
  const ru = clean ? `Вы кикнуты: заблокированный IP (${clean})` : 'Вы кикнуты: заблокированный IP';
  const en = clean ? `Kicked: banned IP (${clean})` : 'Kicked: banned IP';
  return `${ru} / ${en}`.slice(0, KICK_MESSAGE_MAX_CHARS);
}
