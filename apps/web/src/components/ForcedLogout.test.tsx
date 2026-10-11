// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import type { LiveEvent } from '@/lib/live-bus';
import { cachedApiGet } from '@/lib/read-cache';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { ForcedLogout } from './ForcedLogout';

vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));

type SessionRevokedEvent = Extract<LiveEvent, { type: 'session.revoked' }>;

let revokedHandler: ((event: SessionRevokedEvent) => void) | undefined;
let subscribedType: string | undefined;
let hrefSpy: Mock<(href: string) => void>;

const REVOKED: SessionRevokedEvent = {
  type: 'session.revoked',
  ts: '2026-07-23T00:00:00.000Z',
  data: { player_id: 'player-1', session_id: 'sid-1' },
};

beforeEach(() => {
  vi.mocked(useLiveSubscription).mockImplementation((type, handler) => {
    subscribedType = type;
    revokedHandler = handler as (event: SessionRevokedEvent) => void;
  });
  hrefSpy = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      set href(value: string) {
        hrefSpy(value);
      },
      get href() {
        return 'http://localhost/';
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  revokedHandler = undefined;
  subscribedType = undefined;
});

describe('ForcedLogout', () => {
  it('subscribes to session.revoked and renders nothing', () => {
    const { container } = render(<ForcedLogout />);
    expect(subscribedType).toBe('session.revoked');
    expect(container).toBeEmptyDOMElement();
  });

  it('probes /api/v1/me and redirects to /login when the session is gone', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 401 });
    vi.stubGlobal('fetch', fetchMock);
    render(<ForcedLogout />);

    revokedHandler?.(REVOKED);
    await vi.waitFor(() => expect(hrefSpy).toHaveBeenCalledWith('/login'));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/me',
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('drops the cached reads before it sends the tab to /login', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL) =>
        String(input) === '/api/v1/me'
          ? Promise.resolve({ status: 401 })
          : Promise.resolve(new Response('{"n":1}')),
      );
    vi.stubGlobal('fetch', fetchMock);
    await cachedApiGet('/api/v1/forced-logout-cache-probe');
    render(<ForcedLogout />);

    revokedHandler?.(REVOKED);
    await vi.waitFor(() => expect(hrefSpy).toHaveBeenCalledWith('/login'));
    await cachedApiGet('/api/v1/forced-logout-cache-probe');

    const probeCalls = fetchMock.mock.calls.filter(
      ([url]) => url === '/api/v1/forced-logout-cache-probe',
    );
    expect(probeCalls).toHaveLength(2);
  });

  it('stays put when /api/v1/me still authenticates (another device revoked)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    render(<ForcedLogout />);

    revokedHandler?.(REVOKED);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(hrefSpy).not.toHaveBeenCalled();
  });
});
