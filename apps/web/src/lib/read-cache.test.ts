import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedApiGet, clearReadCache, invalidateReadCache } from './read-cache';

function stubFetch() {
  let call = 0;
  const fetchMock = vi.fn(() => {
    call += 1;
    return Promise.resolve(new Response(JSON.stringify({ call }), { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cachedApiGet', () => {
  it('serves a repeat read from memory and shares concurrent reads', async () => {
    const fetchMock = stubFetch();
    const [first, second] = await Promise.all([
      cachedApiGet('/api/v1/players/a/marks'),
      cachedApiGet('/api/v1/players/a/marks'),
    ]);
    expect(first).toEqual(second);
    await cachedApiGet('/api/v1/players/a/marks');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not keep a failed read', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('x', { status: 500 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(cachedApiGet('/api/v1/players/b/dossier')).rejects.toThrow();
    await cachedApiGet('/api/v1/players/b/dossier');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('invalidateReadCache', () => {
  it('drops a read that was still in flight, so the next read goes back to the server', async () => {
    // A read started during a mutation carries pre-action data; once the
    // mutation invalidates the prefix, nobody may be handed that entry again.
    let release: (response: Response) => void = () => {};
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue(new Response('{"fresh":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const stale = cachedApiGet('/api/v1/players/c/moderation-actions');
    invalidateReadCache('/api/v1/players/c');
    const fresh = await cachedApiGet('/api/v1/players/c/moderation-actions');
    release(new Response('{"fresh":false}', { status: 200 }));
    await stale;

    expect(fresh).toEqual({ fresh: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await cachedApiGet('/api/v1/players/c/moderation-actions')).toEqual({ fresh: true });
  });

  it('keeps entries outside the prefix', async () => {
    const fetchMock = stubFetch();
    await cachedApiGet('/api/v1/players/d/marks');
    await cachedApiGet('/api/v1/players/e/marks');
    invalidateReadCache('/api/v1/players/d');
    await cachedApiGet('/api/v1/players/e/marks');
    await cachedApiGet('/api/v1/players/d/marks');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('clearReadCache', () => {
  it('forgets every player, so the next session starts without the previous one’s reads', async () => {
    const fetchMock = stubFetch();
    await cachedApiGet('/api/v1/players/f/dossier');
    await cachedApiGet('/api/v1/players/g/dossier');
    clearReadCache();
    await cachedApiGet('/api/v1/players/f/dossier');
    await cachedApiGet('/api/v1/players/g/dossier');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
