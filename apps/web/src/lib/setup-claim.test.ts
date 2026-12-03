import { createApiClient } from '@squad/api-client';
import { describe, expect, it, vi } from 'vitest';
import { claimSetupToken } from './setup-claim';

const errorBody = (code: string) =>
  JSON.stringify({ code, message: 'm', details: null, request_id: null });

function clientAnswering(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_request: Request) => answer());
  return { fetch, client: createApiClient({ baseUrl: 'http://panel.test/api/v1', fetch }) };
}

describe('claimSetupToken', () => {
  it('posts the token as JSON to /setup/claim-token and accepts a 204', async () => {
    const { fetch, client } = clientAnswering(async () => new Response(null, { status: 204 }));

    expect(await claimSetupToken(client, 'secret-token')).toEqual({ kind: 'accepted' });
    const request = fetch.mock.calls[0]?.[0];
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe('http://panel.test/api/v1/setup/claim-token');
    expect(request?.url).not.toContain('secret-token');
    expect(await request?.json()).toEqual({ token: 'secret-token' });
  });

  it('maps 404 route_not_found (wrong token or closed claim) to rejected', async () => {
    const { client } = clientAnswering(
      async () => new Response(errorBody('route_not_found'), { status: 404 }),
    );
    expect(await claimSetupToken(client, 'x')).toEqual({ kind: 'rejected' });
  });

  it('maps 429 to rate_limited and other statuses to failed', async () => {
    const limited = clientAnswering(
      async () => new Response(errorBody('rate_limited'), { status: 429 }),
    );
    expect(await claimSetupToken(limited.client, 'x')).toEqual({ kind: 'rate_limited' });
    const broken = clientAnswering(
      async () => new Response(errorBody('internal'), { status: 500 }),
    );
    expect(await claimSetupToken(broken.client, 'x')).toEqual({ kind: 'failed', status: 500 });
  });

  it('maps a transport failure to network', async () => {
    const { client } = clientAnswering(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await claimSetupToken(client, 'x')).toEqual({ kind: 'network' });
  });
});
