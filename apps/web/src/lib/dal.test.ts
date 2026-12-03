import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, cache: (fn: unknown) => fn };
});

import * as nextHeaders from 'next/headers';
import { forwardedCookieHeader, getSession, parseMe, requireSession, SESSION_COOKIE } from './dal';

const ME_VIEW = {
  kind: 'session',
  player: { id: 42, steam_id: '76561198000000042', eos_id: null, name: 'TestUser' },
  session: {
    id: '0193f1a2-0000-7000-8000-000000000001',
    login_at: '2026-12-03T06:00:00Z',
    dangerous_until: '2026-12-03T06:15:00Z',
  },
  service_account: null,
  discord: null,
};

const PERMISSIONS_VIEW = {
  permissions: [{ permission: 'servers:read', servers: null }],
  reauth_required: [],
  roles: [],
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const errorBody = (code: string) => ({ code, message: 'm', details: null, request_id: null });

function setCookie(value: string | undefined) {
  vi.mocked(nextHeaders.cookies).mockResolvedValue({
    get: (name: string) => (name === '__Host-sid' && value ? { value } : undefined),
    getAll: () => [
      ...(value ? [{ name: '__Host-sid', value }] : []),
      { name: 'mock-role', value: 'moderator' },
    ],
  } as Awaited<ReturnType<typeof nextHeaders.cookies>>);
}

function stubBackend(answer: (path: string) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (request: Request) => answer(new URL(request.url).pathname));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const ok = (path: string) =>
  path.endsWith('/me/permissions') ? json(200, PERMISSIONS_VIEW) : json(200, ME_VIEW);

const originalApiUrl = process.env.API_URL;
const originalOrigin = process.env.APP_ORIGIN;

beforeEach(() => {
  vi.clearAllMocks();
  setCookie('test-session');
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = originalOrigin;
  if (originalApiUrl === undefined) delete process.env.API_URL;
  else process.env.API_URL = originalApiUrl;
});

describe('SESSION_COOKIE', () => {
  it('equals __Host-sid', () => {
    expect(SESSION_COOKIE).toBe('__Host-sid');
  });
});

describe('getSession', () => {
  it('reads /me and /me/permissions with the session cookie and maps them onto Me', async () => {
    const fetchMock = stubBackend(ok);

    const me = await getSession();

    expect(me).toMatchObject({
      player_id: '42',
      steam_id64: '76561198000000042',
      canonical_name: 'TestUser',
      avatar_url: null,
      kind: 'session',
    });
    expect(me?.permissions).toEqual(expect.arrayContaining(['server:view', 'servers:read']));
    const urls = fetchMock.mock.calls.map(([request]) => new URL(request.url).pathname).sort();
    expect(urls).toEqual(['/api/v1/me', '/api/v1/me/permissions']);
    for (const [request] of fetchMock.mock.calls) {
      expect(request.headers.get('cookie')).toBe('__Host-sid=test-session');
    }
  });

  it('sends Origin from APP_ORIGIN when set', async () => {
    process.env.APP_ORIGIN = 'https://panel.test';
    const fetchMock = stubBackend(ok);
    await getSession();
    expect(fetchMock.mock.calls[0]?.[0].headers.get('origin')).toBe('https://panel.test');
  });

  it('never forwards mock-* cookies in real mode', async () => {
    const fetchMock = stubBackend(ok);
    await getSession();
    expect(fetchMock.mock.calls[0]?.[0].headers.get('cookie')).toBe('__Host-sid=test-session');
  });

  it('in mock mode forwards mock-* cookies and needs no __Host-sid', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_MODE', 'mock');
    setCookie(undefined);
    const fetchMock = stubBackend(ok);
    try {
      expect(await getSession()).not.toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(fetchMock.mock.calls[0]?.[0].headers.get('cookie')).toBe('mock-role=moderator');
  });

  it('forwardedCookieHeader keeps mock-* out in real mode and adds them in mock mode', async () => {
    expect(await forwardedCookieHeader()).toBe('__Host-sid=test-session');
    vi.stubEnv('NEXT_PUBLIC_API_MODE', 'mock');
    try {
      expect(await forwardedCookieHeader()).toBe('__Host-sid=test-session; mock-role=moderator');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('returns null without a session cookie and asks nothing', async () => {
    setCookie(undefined);
    const fetchMock = stubBackend(ok);
    expect(await getSession()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 403])('returns null when the backend answers %i', async (status) => {
    stubBackend(() => json(status, errorBody('unauthenticated')));
    expect(await getSession()).toBeNull();
  });

  it('sends a 5xx to /unavailable, not to /login and not as a 500', async () => {
    stubBackend((path) =>
      path.endsWith('/me/permissions') ? json(500, errorBody('internal')) : ok(path),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(getSession()).rejects.toThrow('NEXT_REDIRECT:/unavailable');
  });

  it('sends a 2xx body of the wrong shape to /unavailable', async () => {
    stubBackend(() => json(200, { player_id: 'old-shape', permissions: [] }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(getSession()).rejects.toThrow('NEXT_REDIRECT:/unavailable');
  });

  it('sends a network failure to /unavailable instead of reporting no session', async () => {
    stubBackend(() => {
      throw new TypeError('fetch failed');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(getSession()).rejects.toThrow('NEXT_REDIRECT:/unavailable');
  });
});

describe('requireSession', () => {
  it('returns Me when the session is valid', async () => {
    stubBackend(ok);
    expect((await requireSession()).player_id).toBe('42');
  });

  it('redirects to /login when the session is absent', async () => {
    setCookie(undefined);
    await expect(requireSession()).rejects.toThrow('NEXT_REDIRECT:/login');
  });

  it('does not redirect to /login when the API is down', async () => {
    stubBackend(() => json(503, errorBody('unavailable')));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(requireSession()).rejects.toThrow('NEXT_REDIRECT:/unavailable');
  });
});

describe('parseMe', () => {
  it('rejects a body without player_id or permissions', () => {
    expect(() => parseMe(null)).toThrow(TypeError);
    expect(() => parseMe({ player_id: 1, permissions: [] })).toThrow(TypeError);
    expect(() => parseMe({ player_id: 'p', permissions: [1] })).toThrow(TypeError);
  });

  it('accepts a body in the panel shape', () => {
    expect(parseMe({ player_id: 'p', permissions: ['server:view'] }).player_id).toBe('p');
  });
});
