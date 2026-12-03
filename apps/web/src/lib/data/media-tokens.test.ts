import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUploadToken, uploadLink } from './media-tokens';

afterEach(() => vi.unstubAllGlobals());

describe('upload tokens', () => {
  it('posts exactly entity_type and entity_id to /media/upload-tokens', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'u-1',
            token: 'u-1.secret',
            entity_type: 'ban',
            entity_id: 7,
            expires_at: '2026-12-10T00:00:00Z',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const view = await createUploadToken({ entity_type: 'ban', entity_id: 7 });
    expect(view.token).toBe('u-1.secret');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url.endsWith('/api/v1/media/upload-tokens')).toBe(true);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ entity_type: 'ban', entity_id: 7 });
  });

  it('builds the public link from the origin and the token', () => {
    expect(uploadLink('https://panel.example.org', '019a.abc_DEF-1')).toBe(
      'https://panel.example.org/upload/019a.abc_DEF-1',
    );
    expect(uploadLink('https://p.test', 'a b/c')).toBe('https://p.test/upload/a%20b%2Fc');
  });
});
