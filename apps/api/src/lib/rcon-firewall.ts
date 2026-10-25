import net from 'node:net';
import { isValidIpOrCidr } from './ip-cidr.js';

/**
 * Whether a `PANEL_RCON_SOURCE_CIDR` value is usable as the source of a
 * source-restricted ufw rule: one IP address or one canonical CIDR block (no
 * host bits). The unspecified address, alone or as `0.0.0.0/0` and `::/0` (the
 * only canonical zero-length prefixes), is refused because it matches every
 * source, which is the exposure the setting exists to close; the bridge refuses
 * the same values (`validate.UFWSource`).
 *
 * @param value - The trimmed setting.
 */
export function isRconSourceCidr(value: string): boolean {
  if (!isValidIpOrCidr(value)) return false;
  const address = value.split('/')[0] ?? '';
  return net.isIPv4(address) ? address !== '0.0.0.0' : /[^0:]/.test(address);
}

/**
 * The `from` values under which a panel-created RCON rule may exist on a host:
 * the configured source, and no source at all, which is what installs before
 * #262 opened. Removing both leaves nothing of the server's RCON rule behind
 * (`ufw_rule` remove is idempotent for a rule that is not there).
 *
 * @param source - The configured `PANEL_RCON_SOURCE_CIDR`, if any.
 */
export function rconRuleSources(source: string | undefined): Array<string | undefined> {
  return source === undefined ? [undefined] : [source, undefined];
}
