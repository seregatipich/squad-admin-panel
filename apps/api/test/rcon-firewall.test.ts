import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
  logRconFirewallPlan,
  planRconFirewall,
  rconRuleSources,
} from '../src/lib/rcon-firewall.js';
import { detectApiRoute, probeTcpPort } from '../src/lib/rcon-reachability.js';

// #262: the api reaches RCON through the docker host gateway, so the host firewall sees the
// api container's address on the network that carries its default route (not the internal
// `app` or `data` networks). The source the rule is restricted to must contain that address;
// a wrong block fails silently, so the panel works it out and says so when it cannot.

const EGRESS_ROUTE = { kind: 'remote', address: '10.231.3.2', subnet: '10.231.3.0/24' } as const;

function interfaces(...entries: Array<[address: string, cidr: string, internal?: boolean]>) {
  return () => ({
    eth0: entries.map(([address, cidr, internal = false]) => ({
      address,
      netmask: '',
      family: 'IPv4' as const,
      mac: '',
      internal,
      cidr,
    })),
  });
}

describe('detectApiRoute', () => {
  it('returns the subnet of the interface that carries the route to the host gateway', async () => {
    // The api sits on app, data and egress; only egress has the default route.
    const route = await detectApiRoute('host.docker.internal', {
      lookup: async () => '172.17.0.1',
      sourceAddressFor: async () => '10.231.3.2',
      interfaces: interfaces(
        ['127.0.0.1', '127.0.0.1/8', true],
        ['10.231.1.2', '10.231.1.2/24'],
        ['10.231.2.2', '10.231.2.2/24'],
        ['10.231.3.2', '10.231.3.2/24'],
      ),
    });

    expect(route).toEqual(EGRESS_ROUTE);
  });

  it('masks the host bits of the interface address down to the network', async () => {
    const route = await detectApiRoute('gateway', {
      lookup: async () => '172.17.0.1',
      sourceAddressFor: async () => '172.20.37.9',
      interfaces: interfaces(['172.20.37.9', '172.20.37.9/20']),
    });

    expect(route).toEqual({ kind: 'remote', address: '172.20.37.9', subnet: '172.20.32.0/20' });
  });

  it('treats a loopback host as local', async () => {
    expect(await detectApiRoute('127.0.0.1')).toEqual({ kind: 'local' });
  });

  it('treats a host that is one of the api own addresses as local', async () => {
    const route = await detectApiRoute('panel-host', {
      lookup: async () => '192.0.2.10',
      sourceAddressFor: async () => '192.0.2.10',
      interfaces: interfaces(['192.0.2.10', '192.0.2.10/24']),
    });

    expect(route).toEqual({ kind: 'local' });
  });

  it('gives up when the host does not resolve or no interface owns the source address', async () => {
    const unresolvable = await detectApiRoute('nowhere.invalid', {
      lookup: async () => {
        throw new Error('ENOTFOUND');
      },
      sourceAddressFor: async () => '10.0.0.2',
      interfaces: interfaces(['10.0.0.2', '10.0.0.2/24']),
    });
    const unowned = await detectApiRoute('gateway', {
      lookup: async () => '172.17.0.1',
      sourceAddressFor: async () => '10.9.9.9',
      interfaces: interfaces(['10.0.0.2', '10.0.0.2/24']),
    });

    expect(unresolvable).toBeUndefined();
    expect(unowned).toBeUndefined();
  });
});

describe('planRconFirewall', () => {
  it('uses the detected subnet when nothing is configured', async () => {
    const plan = await planRconFirewall(
      undefined,
      'host.docker.internal',
      async () => EGRESS_ROUTE,
    );

    expect(plan).toMatchObject({
      source: '10.231.3.0/24',
      origin: 'detected',
      route: EGRESS_ROUTE,
    });
    expect(plan.warning).toBeUndefined();
  });

  it('keeps a configured source that contains the address the api connects from', async () => {
    const plan = await planRconFirewall(
      '10.231.0.0/16',
      'host.docker.internal',
      async () => EGRESS_ROUTE,
    );

    expect(plan).toMatchObject({ source: '10.231.0.0/16', origin: 'configured' });
    expect(plan.warning).toBeUndefined();
  });

  it('warns, naming the right subnet, when the configured source misses the api address', async () => {
    // The subnet of the internal `app` network: the common wrong answer.
    const plan = await planRconFirewall(
      '10.231.1.0/24',
      'host.docker.internal',
      async () => EGRESS_ROUTE,
    );

    expect(plan.source).toBe('10.231.1.0/24');
    expect(plan.origin).toBe('configured');
    expect(plan.warning).toContain('10.231.1.0/24');
    expect(plan.warning).toContain('10.231.3.2');
    expect(plan.warning).toContain('PANEL_RCON_SOURCE_CIDR=10.231.3.0/24');
  });

  it('warns about an IPv6 source because the api reaches the host over IPv4', async () => {
    const plan = await planRconFirewall(
      'fd00::/8',
      'host.docker.internal',
      async () => EGRESS_ROUTE,
    );

    expect(plan.warning).toContain('10.231.3.0/24');
  });

  it('opens nothing for a host the api reaches locally', async () => {
    const plan = await planRconFirewall(undefined, '127.0.0.1', async () => ({ kind: 'local' }));

    expect(plan).toEqual({ origin: 'local' });
  });

  it('opens nothing and asks for the setting when the route cannot be worked out', async () => {
    const plan = await planRconFirewall(undefined, 'host.docker.internal', async () => undefined);

    expect(plan.source).toBeUndefined();
    expect(plan.origin).toBe('undetected');
    expect(plan.warning).toContain('PANEL_RCON_SOURCE_CIDR');
  });

  it('keeps the configured source when the route cannot be worked out', async () => {
    const plan = await planRconFirewall(
      '10.231.3.0/24',
      'host.docker.internal',
      async () => undefined,
    );

    expect(plan).toEqual({ source: '10.231.3.0/24', origin: 'configured' });
  });
});

describe('logRconFirewallPlan', () => {
  const log = () => ({ info: vi.fn(), warn: vi.fn() });

  it('warns with the plan warning', () => {
    const logger = log();
    logRconFirewallPlan(logger, { origin: 'undetected', warning: 'set it' });

    expect(logger.warn).toHaveBeenCalledWith({ origin: 'undetected' }, 'set it');
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('reports the source in use otherwise', () => {
    const logger = log();
    logRconFirewallPlan(logger, { source: '10.231.3.0/24', origin: 'detected' });

    expect(logger.info).toHaveBeenCalledWith(
      { source: '10.231.3.0/24', origin: 'detected' },
      'RCON firewall source',
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('probeTcpPort', () => {
  it('reports a listening port as reachable', async () => {
    const server = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    try {
      expect(await probeTcpPort('127.0.0.1', port, 1000)).toBe('reachable');
    } finally {
      server.close();
    }
  });

  it('reports a refused connection as reachable: the packets got through, only nothing listens yet', async () => {
    const server = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    await new Promise((resolve) => server.close(resolve));

    expect(await probeTcpPort('127.0.0.1', port, 1000)).toBe('reachable');
  });

  it('reports silence as filtered: a firewall that drops packets never answers', async () => {
    const silent = () => Object.assign(new EventEmitter(), { destroy: vi.fn() });

    expect(await probeTcpPort('192.0.2.1', 21114, 20, silent as never)).toBe('filtered');
  });

  it('reports any other failure as unreachable', async () => {
    const failing = () => {
      const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      queueMicrotask(() =>
        socket.emit('error', Object.assign(new Error('no route'), { code: 'EHOSTUNREACH' })),
      );
      return socket;
    };

    expect(await probeTcpPort('192.0.2.1', 21114, 1000, failing as never)).toBe('unreachable');
  });
});

// #282: the source recorded when the rule was opened decides where it is removed.
describe('rconRuleSources', () => {
  it('removes under the recorded source and once unrestricted, whatever is computed now', () => {
    expect(rconRuleSources('10.231.0.0/16', '172.18.0.0/16')).toEqual(['172.18.0.0/16', undefined]);
    expect(rconRuleSources(undefined, '172.18.0.0/16')).toEqual(['172.18.0.0/16', undefined]);
  });

  it('falls back to the computed source for a row without a recorded one', () => {
    expect(rconRuleSources('10.231.0.0/16', null)).toEqual(['10.231.0.0/16', undefined]);
    expect(rconRuleSources('10.231.0.0/16')).toEqual(['10.231.0.0/16', undefined]);
    expect(rconRuleSources(undefined, null)).toEqual([undefined]);
  });
});
