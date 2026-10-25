import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { createConnection, type Socket } from 'node:net';
import os from 'node:os';

/**
 * How the api reaches the host that runs the game servers' RCON listeners.
 * `local` means the connection never leaves the machine (loopback or one of the
 * api's own addresses), so no firewall rule is involved; `remote` carries the
 * api's address on the route and the subnet of the network that address is on.
 */
export type ApiRoute = { kind: 'local' } | { kind: 'remote'; address: string; subnet: string };

/** The operating-system lookups {@link detectApiRoute} needs, replaceable in tests. */
export interface ApiRouteDeps {
  /** Resolves a host name to one IPv4 address. */
  lookup: (host: string) => Promise<string>;
  /** The local address the kernel picks for traffic to `address`. */
  sourceAddressFor: (address: string) => Promise<string>;
  interfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}

const systemDeps: ApiRouteDeps = {
  lookup: async (host) => (await dns.lookup(host, { family: 4 })).address,
  sourceAddressFor: (address) =>
    new Promise((resolve, reject) => {
      // Connecting a UDP socket sends nothing: it only makes the kernel choose the
      // route, and with it the source address, for the destination.
      const socket = dgram.createSocket('udp4');
      socket.once('error', (err) => {
        socket.close();
        reject(err);
      });
      socket.connect(9, address, () => {
        const { address: source } = socket.address();
        socket.close();
        resolve(source);
      });
    }),
  interfaces: os.networkInterfaces,
};

/** `10.231.3.2/24` -> `10.231.3.0/24`. */
function networkOf(cidr: string): string | undefined {
  const [address, prefixText] = cidr.split('/');
  const prefix = Number(prefixText);
  const octets = address?.split('.').map(Number);
  if (octets?.length !== 4 || !Number.isInteger(prefix) || prefix < 1 || prefix > 32) {
    return undefined;
  }
  const value = octets.reduce((acc, octet) => acc * 256 + octet, 0);
  const hostSpan = 2 ** (32 - prefix);
  const network = value - (value % hostSpan);
  const text = [24, 16, 8, 0].map((shift) => Math.floor(network / 2 ** shift) % 256).join('.');
  return `${text}/${prefix}`;
}

/**
 * Works out which address and subnet the host firewall sees the api connecting
 * from when it dials `host` (the RCON listener). The api container is usually on
 * several compose networks; only one of them has a default route, so the source
 * is that network's, not the subnet of whichever network an operator inspects.
 *
 * @param host - The RCON host the api dials (`RCON_HOST_DEFAULT`).
 * @param deps - Operating-system lookups; defaults to the real ones.
 * @returns The route, or `undefined` when it cannot be determined (the host does
 *   not resolve, or no interface owns the chosen source address).
 */
export async function detectApiRoute(
  host: string,
  deps: ApiRouteDeps = systemDeps,
): Promise<ApiRoute | undefined> {
  try {
    const target = await deps.lookup(host);
    const owned = Object.values(deps.interfaces()).flatMap((list) => list ?? []);
    if (target.startsWith('127.') || owned.some((entry) => entry.address === target)) {
      return { kind: 'local' };
    }
    const address = await deps.sourceAddressFor(target);
    const entry = owned.find((candidate) => candidate.address === address);
    if (!entry) return undefined;
    if (entry.internal) return { kind: 'local' };
    const subnet = networkOf(entry.cidr ?? '');
    return subnet ? { kind: 'remote', address, subnet } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `reachable`: the host answered the SYN, with an accept or a refusal, so the
 * firewall lets the api through. `filtered`: no answer in time, which is what a
 * firewall that drops packets produces. `unreachable`: the connection failed for
 * another reason (no route, name not found).
 */
export type PortProbe = 'reachable' | 'filtered' | 'unreachable';

/**
 * Tells whether a TCP port can be reached from here, without speaking to it. A
 * refusal counts as reachable, so the probe can run before the game listens on
 * the port: a default-deny firewall drops the SYN and the connect times out, an
 * open one answers with a reset.
 *
 * @param host - Host to dial.
 * @param port - TCP port.
 * @param timeoutMs - How long silence is allowed to last before the port counts as filtered.
 * @param connect - Socket factory; defaults to `net.createConnection`.
 */
export function probeTcpPort(
  host: string,
  port: number,
  timeoutMs = 3000,
  connect: (options: { host: string; port: number }) => Socket = createConnection,
): Promise<PortProbe> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const settle = (result: PortProbe) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => settle('filtered'), timeoutMs);
    socket.once('connect', () => settle('reachable'));
    socket.once('error', (err: NodeJS.ErrnoException) =>
      settle(err.code === 'ECONNREFUSED' ? 'reachable' : 'unreachable'),
    );
  });
}
