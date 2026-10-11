/**
 * IPv6 literal parsing shared by the panel's address policies: the dial-target
 * guard in `network-host.ts`, the outbound-URL guard and the banned-IP rule
 * matcher in `@squad/shared-config`. Each of them applies its own IPv4 rules
 * and range tables on top; only the literal grammar lives here, so a fix to it
 * reaches all three.
 *
 * Pure string logic with no Node imports, because `apps/web` bundles this
 * package too.
 */

/**
 * Parses the dotted-quad tail of an IPv6 literal such as `::ffff:1.2.3.4`.
 * Each caller decides how strict an IPv4 spelling it accepts.
 *
 * @returns The four octets, or `null` when the text is not an accepted IPv4 address.
 */
export type Ipv4TailParser = (text: string) => readonly number[] | null;

const IPV6_GROUP = /^[0-9a-f]{1,4}$/i;

function parseGroups(part: string): number[] | null {
  if (part === '') return [];
  const groups: number[] = [];
  for (const group of part.split(':')) {
    if (!IPV6_GROUP.test(group)) return null;
    groups.push(Number.parseInt(group, 16));
  }
  return groups;
}

/**
 * Expands an IPv6 literal (no brackets, no zone id) to its eight 16-bit
 * groups. Accepts one `::` compression and an IPv4 tail (`::ffff:1.2.3.4`),
 * which becomes the last two groups. Hex digits are case-insensitive.
 *
 * @param text - The literal.
 * @param parseIpv4Tail - Parser for the dotted-quad tail; a tail it rejects makes the literal invalid.
 * @returns The eight groups, or `null` when `text` is not a valid literal.
 */
export function parseIpv6Groups(text: string, parseIpv4Tail: Ipv4TailParser): number[] | null {
  let body = text;
  const tail: number[] = [];
  const lastColon = body.lastIndexOf(':');
  const lastPart = body.slice(lastColon + 1);
  if (lastPart.includes('.')) {
    const octets = parseIpv4Tail(lastPart);
    if (!octets) return null;
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    tail.push((a << 8) | b, (c << 8) | d);
    // Keep a `::` that directly precedes the IPv4 part; drop a single `:`.
    body = body.slice(0, lastColon + 1);
    if (!body.endsWith('::')) body = body.slice(0, -1);
  }
  const halves = body.split('::');
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    const groups = parseGroups(body);
    if (!groups) return null;
    const all = [...groups, ...tail];
    return all.length === 8 ? all : null;
  }
  const head = parseGroups(halves[0] as string);
  const rest = parseGroups(halves[1] as string);
  if (!head || !rest) return null;
  const known = head.length + rest.length + tail.length;
  if (known > 7) return null;
  return [...head, ...new Array<number>(8 - known).fill(0), ...rest, ...tail];
}

/** Folds eight 16-bit groups from {@link parseIpv6Groups} into one 128-bit integer. */
export function ipv6GroupsToBigInt(groups: readonly number[]): bigint {
  return groups.reduce((value, group) => (value << 16n) | BigInt(group), 0n);
}
