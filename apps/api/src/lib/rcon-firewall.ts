import net from 'node:net';
import { isValidIpOrCidr } from './ip-cidr.js';
import { type ApiRoute, detectApiRoute } from './rcon-reachability.js';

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
 * The `from` values under which a panel-created RCON rule may exist on a host.
 * The source recorded when the rule was opened (`server_settings.rcon_firewall_source`)
 * is authoritative, so the rule is found after `PANEL_RCON_SOURCE_CIDR` was edited or
 * the `egress` subnet changed; a row without one (installs before #282) falls back
 * to the source computed now. The unrestricted form is always included: it is what
 * installs before #262 opened. Removing these leaves nothing of the server's RCON
 * rule behind (`ufw_rule` remove is idempotent for a rule that is not there).
 *
 * @param source - The source computed now: `PANEL_RCON_SOURCE_CIDR` or the detected subnet, if any.
 * @param recorded - The source the rule was opened for, if the panel recorded it.
 */
export function rconRuleSources(
  source: string | undefined,
  recorded?: string | null,
): Array<string | undefined> {
  const restricted = recorded ?? source;
  return restricted === undefined ? [undefined] : [restricted, undefined];
}

/**
 * The source the panel restricts a server's RCON TCP rule to, and why.
 * `configured`: `PANEL_RCON_SOURCE_CIDR`. `detected`: the subnet the api connects
 * from, used when nothing is configured. `local`: the api reaches RCON without
 * leaving the machine, so no rule is needed. `undetected`: nothing configured
 * and the route could not be worked out, so no rule is opened.
 */
export interface RconFirewallPlan {
  source?: string;
  origin: 'configured' | 'detected' | 'local' | 'undetected';
  /** The route the api connects over, when it was detected. */
  route?: Extract<ApiRoute, { kind: 'remote' }>;
  /** What an operator has to fix, when the plan will leave the panel without RCON. */
  warning?: string;
}

function ipv4InCidr(cidr: string, address: string): boolean {
  const [network, prefixText] = cidr.split('/');
  if (!network || !net.isIPv4(network)) return false;
  const toNumber = (ip: string) =>
    ip.split('.').reduce((acc, octet) => acc * 256 + Number(octet), 0);
  const hostSpan = 2 ** (32 - Number(prefixText ?? 32));
  return Math.floor(toNumber(network) / hostSpan) === Math.floor(toNumber(address) / hostSpan);
}

/**
 * Decides the source for the RCON rule. The api reaches the game servers through
 * `host.docker.internal`, and the host firewall sees the address of the api's
 * network that has the default route: the egress network, not the internal `app`
 * or `data` ones. A configured block that misses that address leaves the panel
 * without RCON and nothing says why, so it is checked against the detected route
 * and the plan carries a warning naming the right subnet. With nothing configured
 * the detected subnet is used.
 *
 * @param configured - `PANEL_RCON_SOURCE_CIDR`, if set.
 * @param rconHost - The host the api dials for RCON (`RCON_HOST_DEFAULT`).
 * @param detect - Route detection; defaults to the real one.
 */
export async function planRconFirewall(
  configured: string | undefined,
  rconHost: string,
  detect: (host: string) => Promise<ApiRoute | undefined> = detectApiRoute,
): Promise<RconFirewallPlan> {
  const route = await detect(rconHost);
  const remote = route?.kind === 'remote' ? route : undefined;
  if (configured) {
    if (remote && !ipv4InCidr(configured, remote.address)) {
      return {
        source: configured,
        origin: 'configured',
        route: remote,
        warning:
          `PANEL_RCON_SOURCE_CIDR=${configured} does not contain ${remote.address}, the address the api ` +
          `connects to ${rconHost} from, so the host firewall drops the panel's RCON connections. ` +
          `Set PANEL_RCON_SOURCE_CIDR=${remote.subnet}.`,
      };
    }
    return { source: configured, origin: 'configured', ...(remote && { route: remote }) };
  }
  if (remote) return { source: remote.subnet, origin: 'detected', route: remote };
  if (route) return { origin: 'local' };
  return {
    origin: 'undetected',
    warning:
      `Cannot work out which address the api connects to ${rconHost} from, so no RCON rule is ` +
      'opened in the firewall. Set PANEL_RCON_SOURCE_CIDR to the subnet of the api container ' +
      'network that has the default route (the egress network).',
  };
}

/**
 * Logs the outcome of {@link planRconFirewall}: a warning when the panel will be
 * cut off from RCON, otherwise the source in use.
 */
export function logRconFirewallPlan(
  log: { info: (obj: object, msg: string) => void; warn: (obj: object, msg: string) => void },
  plan: RconFirewallPlan,
): void {
  if (plan.warning) {
    log.warn({ origin: plan.origin }, plan.warning);
    return;
  }
  log.info({ source: plan.source, origin: plan.origin }, 'RCON firewall source');
}
