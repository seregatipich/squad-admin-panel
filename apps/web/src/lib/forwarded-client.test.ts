import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const headers = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({ headers }));

import { forwardedClientHeaders } from './forwarded-client';

beforeEach(() => {
  headers.mockReset();
});

describe('forwardedClientHeaders', () => {
  it('relays the visitor address the proxy put in x-forwarded-for', async () => {
    headers.mockResolvedValue(new Headers({ 'x-forwarded-for': '203.0.113.7' }));

    await expect(forwardedClientHeaders()).resolves.toEqual({ 'x-forwarded-for': '203.0.113.7' });
  });

  it('adds nothing for a request that did not come through the proxy', async () => {
    headers.mockResolvedValue(new Headers());

    await expect(forwardedClientHeaders()).resolves.toEqual({});
  });
});
