import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { type FetchBanListOptions, fetchBanList } from '../../src/ban-sync/fetch-source.js';

/**
 * Covers the connect-time DNS guard, the per-hop redirect policy and the
 * timeout/size mappings of `fetchBanList` (audit #100) that the sibling
 * `fetch-source.test.ts` leaves open. Servers listen on loopback; the tests
 * opt that one address back in through `isAddressAllowed` and point a fake
 * hostname at it through the injected `lookup`.
 */
const LOOPBACK_ONLY: FetchBanListOptions = {
  isAddressAllowed: (address) => address === '127.0.0.1',
};

const servers: Server[] = [];

async function listen(handler: RequestListener): Promise<{ port: number; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? '');
    handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('failed to bind test server');
  return { port: address.port, hits };
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('fetchBanList DNS guard', () => {
  it('refuses a name when ANY of its resolved addresses is private', async () => {
    const target = await listen((_req, res) => res.end('Banned:1:0'));

    await expect(
      fetchBanList(`http://mixed.example.com:${target.port}/`, null, {
        ...LOOPBACK_ONLY,
        lookup: async () => [
          { address: '127.0.0.1', family: 4 },
          { address: '10.0.0.7', family: 4 },
        ],
      }),
    ).rejects.toMatchObject({ reason: 'forbidden_destination' });
    expect(target.hits).toEqual([]);
  });

  it.each([
    ['cloud metadata', '169.254.169.254'],
    ['loopback', '127.0.0.1'],
    ['RFC1918', '192.168.1.10'],
    ['IPv6 loopback', '::1'],
    ['IPv4-mapped IPv6 metadata', '::ffff:169.254.169.254'],
  ])('refuses a hostname resolving to %s under the production policy', async (_label, address) => {
    await expect(
      fetchBanList('http://bans.example.com/list.cfg', null, {
        lookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
      }),
    ).rejects.toMatchObject({ reason: 'forbidden_destination' });
  });

  it('names the refused hostname and address in the error message', async () => {
    await expect(
      fetchBanList('http://bans.example.com/list.cfg', null, {
        lookup: async () => [{ address: '10.1.2.3', family: 4 }],
      }),
    ).rejects.toThrow(/bans\.example\.com resolves to 10\.1\.2\.3/);
  });

  it('connects to a hostname whose every address is allowed, through the injected lookup', async () => {
    const target = await listen((_req, res) => res.end('Banned:76561198000000010:0'));
    const lookups: string[] = [];

    const result = await fetchBanList(`http://bans.example.com:${target.port}/list`, null, {
      ...LOOPBACK_ONLY,
      lookup: async (hostname) => {
        lookups.push(hostname);
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });

    expect(result.text).toBe('Banned:76561198000000010:0');
    expect(lookups).toEqual(['bans.example.com']);
    expect(target.hits).toEqual(['/list']);
  });

  it('re-resolves on the redirect hop and refuses a second host that rebinds to a private address', async () => {
    const target = await listen((_req, res) => res.end('should not be reached'));
    const first = await listen((_req, res) => {
      res.writeHead(302, { location: `http://rebind.example.com:${target.port}/list` });
      res.end();
    });
    const lookups: string[] = [];

    await expect(
      fetchBanList(`http://origin.example.com:${first.port}/`, 'Bearer secret', {
        ...LOOPBACK_ONLY,
        lookup: async (hostname) => {
          lookups.push(hostname);
          const address = hostname === 'origin.example.com' ? '127.0.0.1' : '10.9.9.9';
          return [{ address, family: 4 }];
        },
      }),
    ).rejects.toMatchObject({ reason: 'forbidden_destination' });

    expect(lookups).toEqual(['origin.example.com', 'rebind.example.com']);
    expect(target.hits).toEqual([]);
  });

  it('maps a name that resolves to no address to a network error', async () => {
    await expect(
      fetchBanList('http://gone.example.com/', null, { lookup: async () => [] }),
    ).rejects.toMatchObject({ reason: 'network', message: expect.stringContaining('ENOTFOUND') });
  });

  it('maps a failing resolver to a network error, not a forbidden destination', async () => {
    await expect(
      fetchBanList('http://down.example.com/', null, {
        lookup: async () => {
          throw new Error('resolver unavailable');
        },
      }),
    ).rejects.toMatchObject({ reason: 'network', message: expect.stringContaining('unavailable') });
  });

  it('maps a refused connection to a network error', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const address = closed.address();
    if (!address || typeof address === 'string') throw new Error('failed to bind test server');
    await new Promise((resolve) => closed.close(resolve));

    await expect(
      fetchBanList(`http://127.0.0.1:${address.port}/`, null, LOOPBACK_ONLY),
    ).rejects.toMatchObject({ reason: 'network' });
  });
});

describe('fetchBanList redirect policy', () => {
  it('refuses a redirect to a non-http scheme', async () => {
    const origin = await listen((_req, res) => {
      res.writeHead(302, { location: 'file:///etc/passwd' });
      res.end();
    });

    await expect(
      fetchBanList(`http://127.0.0.1:${origin.port}/`, null, LOOPBACK_ONLY),
    ).rejects.toMatchObject({ reason: 'forbidden_destination' });
  });

  it('refuses a redirect to an internal hostname without connecting to it', async () => {
    const origin = await listen((_req, res) => {
      res.writeHead(307, { location: 'http://redis:6379/' });
      res.end();
    });

    await expect(
      fetchBanList(`http://127.0.0.1:${origin.port}/`, null, LOOPBACK_ONLY),
    ).rejects.toMatchObject({ reason: 'forbidden_destination' });
  });

  it('refuses a redirect to an IP literal the address policy does not admit', async () => {
    const target = await listen((_req, res) => res.end('secret'));
    const origin = await listen((_req, res) => {
      res.writeHead(302, { location: `http://[::1]:${target.port}/` });
      res.end();
    });

    await expect(
      fetchBanList(`http://origin.example.com:${origin.port}/`, null, {
        ...LOOPBACK_ONLY,
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toMatchObject({ reason: 'forbidden_destination' });
    expect(target.hits).toEqual([]);
  });

  it('reports a redirect without a Location header as an http_status error', async () => {
    const origin = await listen((_req, res) => {
      res.writeHead(302);
      res.end();
    });

    await expect(
      fetchBanList(`http://127.0.0.1:${origin.port}/`, null, LOOPBACK_ONLY),
    ).rejects.toMatchObject({
      reason: 'http_status',
      message: expect.stringContaining('Location'),
    });
  });

  it('follows exactly five redirects and fails on the sixth', async () => {
    const hopsFor = (total: number): RequestListener => {
      return (req, res) => {
        const hop = Number((req.url ?? '/0').slice(1));
        if (hop < total) {
          res.writeHead(302, { location: `/${hop + 1}` });
          res.end();
          return;
        }
        res.end('Banned:76561198000000011:0');
      };
    };
    const five = await listen(hopsFor(5));
    const six = await listen(hopsFor(6));

    const ok = await fetchBanList(`http://127.0.0.1:${five.port}/0`, null, LOOPBACK_ONLY);
    expect(ok.text).toBe('Banned:76561198000000011:0');
    expect(five.hits).toEqual(['/0', '/1', '/2', '/3', '/4', '/5']);

    await expect(
      fetchBanList(`http://127.0.0.1:${six.port}/0`, null, LOOPBACK_ONLY),
    ).rejects.toMatchObject({
      reason: 'http_status',
      message: expect.stringContaining('more than 5 redirects'),
    });
  });

  it('treats a non-redirect 3xx (304) as an http_status error', async () => {
    const origin = await listen((_req, res) => {
      res.writeHead(304);
      res.end();
    });

    await expect(
      fetchBanList(`http://127.0.0.1:${origin.port}/`, null, LOOPBACK_ONLY),
    ).rejects.toMatchObject({ reason: 'http_status' });
  });

  it('sends the auth header again after a cross-origin round trip back to the source origin', async () => {
    const auth: Array<string | undefined> = [];
    const other = await listen((req, res) => {
      auth.push(`other:${req.headers.authorization}`);
      res.writeHead(302, { location: `http://127.0.0.1:${origin.port}/final` });
      res.end();
    });
    const origin = await listen((req, res) => {
      auth.push(`origin:${req.headers.authorization}`);
      if (req.url === '/final') {
        res.end('Banned:76561198000000012:0');
        return;
      }
      res.writeHead(302, { location: `http://other.example.com:${other.port}/` });
      res.end();
    });

    const result = await fetchBanList(`http://127.0.0.1:${origin.port}/`, 'Bearer tok', {
      isAddressAllowed: (address) => address === '127.0.0.1' || address === '::1',
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });

    expect(result.text).toBe('Banned:76561198000000012:0');
    expect(auth).toEqual(['origin:Bearer tok', 'other:undefined', 'origin:Bearer tok']);
  });
});

describe('fetchBanList timeouts and size limits', () => {
  it('maps a stalled body (headers sent, then silence) to a timeout', async () => {
    const origin = await listen((_req, res) => {
      res.writeHead(200);
      res.write('Banned:1:0\n');
      // never end: the abort fires while the body is being read
    });

    await expect(
      fetchBanList(`http://127.0.0.1:${origin.port}/`, null, { ...LOOPBACK_ONLY, timeoutMs: 150 }),
    ).rejects.toMatchObject({
      reason: 'timeout',
      message: expect.stringContaining('150ms'),
    });
  });

  it('maps a server that stalls before the first byte to a timeout naming the limit', async () => {
    const origin = await listen(() => {
      // never respond
    });

    await expect(
      fetchBanList(`http://127.0.0.1:${origin.port}/`, null, { ...LOOPBACK_ONLY, timeoutMs: 100 }),
    ).rejects.toMatchObject({ reason: 'timeout', message: expect.stringContaining('100ms') });
  });

  it('accepts a body of exactly maxBytes and rejects one byte more', async () => {
    const exact = await listen((_req, res) => {
      res.writeHead(200);
      res.end('x'.repeat(64));
    });
    const over = await listen((_req, res) => {
      res.writeHead(200);
      res.end('x'.repeat(65));
    });

    const ok = await fetchBanList(`http://127.0.0.1:${exact.port}/`, null, {
      ...LOOPBACK_ONLY,
      maxBytes: 64,
    });
    expect(ok.bytes).toBe(64);

    await expect(
      fetchBanList(`http://127.0.0.1:${over.port}/`, null, { ...LOOPBACK_ONLY, maxBytes: 64 }),
    ).rejects.toMatchObject({ reason: 'size_limit_exceeded' });
  });

  it('counts bytes, not characters, for multi-byte bodies', async () => {
    const origin = await listen((_req, res) => {
      res.writeHead(200);
      res.end('я'.repeat(40)); // 80 bytes in UTF-8, 40 characters
    });

    await expect(
      fetchBanList(`http://127.0.0.1:${origin.port}/`, null, { ...LOOPBACK_ONLY, maxBytes: 60 }),
    ).rejects.toMatchObject({ reason: 'size_limit_exceeded' });
  });

  it('decodes a multi-byte body split across chunks', async () => {
    const origin = await listen(async (_req, res) => {
      const bytes = Buffer.from('Banned:я:0', 'utf-8');
      res.writeHead(200);
      res.write(bytes.subarray(0, 8));
      await new Promise((resolve) => setTimeout(resolve, 20));
      res.end(bytes.subarray(8));
    });

    const result = await fetchBanList(`http://127.0.0.1:${origin.port}/`, null, LOOPBACK_ONLY);
    expect(result.text).toBe('Banned:я:0');
    expect(result.bytes).toBe(Buffer.byteLength('Banned:я:0'));
  });

  it('reports a non-2xx final status after a redirect', async () => {
    const origin = await listen((req, res) => {
      if (req.url === '/') {
        res.writeHead(302, { location: '/gone' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end('nope');
    });

    await expect(
      fetchBanList(`http://127.0.0.1:${origin.port}/`, null, LOOPBACK_ONLY),
    ).rejects.toMatchObject({ reason: 'http_status', message: expect.stringContaining('404') });
  });
});
