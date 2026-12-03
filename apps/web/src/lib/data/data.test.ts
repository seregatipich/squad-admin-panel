// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError } from '@/test-support';
import { classifyLoadFailure } from './access';
import { listChat } from './chat';
import { exportEvents, listEvents } from './events';
import {
  clearPlayerNames,
  listPlayers,
  playerNames,
  resolvePlayerId,
  resolvePlayerRef,
} from './players';
import { encodeQuery } from './transport';

function stubFetch(answer: (url: URL) => unknown) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://panel.test');
      urls.push(url.pathname + url.search);
      return Promise.resolve(new Response(JSON.stringify(answer(url))));
    }),
  );
  return urls;
}

const summary = (id: number, last_name: string) => ({
  id,
  steam_id: null,
  eos_id: null,
  last_name,
  steam_eos_conflict: false,
  first_seen_at: '2026-01-01T00:00:00Z',
  last_seen_at: '2026-01-01T00:00:00Z',
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearPlayerNames();
});

describe('encodeQuery', () => {
  it('drops empty values and repeats arrays', () => {
    expect(encodeQuery({ a: 'x', b: '', c: null, d: undefined, e: false, f: [1, 2] })).toBe(
      '?a=x&e=false&f=1&f=2',
    );
    expect(encodeQuery({})).toBe('');
  });
});

describe('request shapes', () => {
  it('maps the list queries onto the backend parameter names', async () => {
    const urls = stubFetch(() => ({ items: [], next_cursor: null }));
    await listPlayers({ q: ' brav ', online: true, serverId: 's1', cursor: 'c', limit: 50 });
    await listChat({
      serverId: 's1',
      playerRef: '1002',
      q: 'гг',
      flagged: true,
      from: 'F',
      to: 'T',
    });
    await listEvents({ types: ['PLAYER_DIED', 'CHAT_MESSAGE'], playerId: 1002, limit: 100 });
    expect(urls).toEqual([
      '/api/v1/players?q=brav&server_id=s1&online=true&cursor=c&limit=50',
      '/api/v1/chat?server_id=s1&player_id=1002&q=%D0%B3%D0%B3&flagged=true&from=F&to=T',
      '/api/v1/events?player_id=1002&types=PLAYER_DIED%2CCHAT_MESSAGE&limit=100',
    ]);
  });
});

describe('exportEvents', () => {
  it('asks GET /events for NDJSON without paging and returns the body as a Blob', async () => {
    const calls: Array<{ url: string; accept: string | null }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          accept: new Headers(init?.headers).get('accept'),
        });
        return Promise.resolve(
          new Response('{"id":1}\n{"id":2}\n', {
            headers: { 'content-type': 'application/x-ndjson' },
          }),
        );
      }),
    );
    const blob = await exportEvents({ serverId: 's1', types: ['PLAYER_DIED'], playerId: 7 });
    expect(calls).toEqual([
      {
        url: '/api/v1/events?server_id=s1&player_id=7&types=PLAYER_DIED',
        accept: 'application/x-ndjson',
      },
    ]);
    expect(await blob.text()).toBe('{"id":1}\n{"id":2}\n');
    expect(blob.type).toBe('application/x-ndjson');
  });
});

describe('resolvePlayerRef', () => {
  it('passes ids through without a request', async () => {
    const urls = stubFetch(() => ({ items: [], next_cursor: null }));
    expect(await resolvePlayerRef('76561198000733103')).toEqual({
      kind: 'ref',
      ref: '76561198000733103',
    });
    expect(await resolvePlayerRef('  ')).toEqual({ kind: 'none' });
    expect(urls).toEqual([]);
  });

  it('uses a unique or exact nickname match, else reports the candidates', async () => {
    stubFetch((url) => {
      const q = url.searchParams.get('q');
      if (q === 'solo') return { items: [summary(7, 'Solo_Pro')], next_cursor: null };
      if (q === 'bear')
        return { items: [summary(1, 'Bear'), summary(2, 'Bear2')], next_cursor: null };
      if (q === 'be')
        return { items: [summary(1, 'Bear'), summary(2, 'Bear2')], next_cursor: null };
      return { items: [], next_cursor: null };
    });
    expect(await resolvePlayerRef('solo')).toEqual({ kind: 'ref', ref: '7' });
    expect(await resolvePlayerRef('bear')).toEqual({ kind: 'ref', ref: '1' });
    expect(await resolvePlayerRef('be')).toMatchObject({
      kind: 'ambiguous',
      candidates: [{ id: 1 }, { id: 2 }],
    });
    expect(await resolvePlayerRef('nobody')).toEqual({ kind: 'unknown', input: 'nobody' });
  });
});

describe('resolvePlayerId (events take players.id only)', () => {
  it('turns a SteamID64 into players.id and keeps numeric ids as they are', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://panel.test');
        urls.push(url.pathname);
        if (url.pathname === '/api/v1/players/76561198000733103') {
          return Promise.resolve(new Response(JSON.stringify({ ...summary(1001, 'Krovlin') })));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: 'not_found',
              message: 'not found',
              details: null,
              request_id: null,
            }),
            { status: 404 },
          ),
        );
      }),
    );
    expect(await resolvePlayerId('1002')).toEqual({ kind: 'ref', ref: '1002' });
    expect(await resolvePlayerId('76561198000733103')).toEqual({ kind: 'ref', ref: '1001' });
    expect(await resolvePlayerId('76561198000000001')).toEqual({
      kind: 'unknown',
      input: '76561198000000001',
    });
    expect(urls).toEqual([
      '/api/v1/players/76561198000733103',
      '/api/v1/players/76561198000000001',
    ]);
  });
});

describe('playerNames', () => {
  it('fetches each id once and caches it', async () => {
    const urls = stubFetch((url) =>
      summary(Number(url.pathname.split('/').pop()), `P${url.pathname.split('/').pop()}`),
    );
    const first = await playerNames([1, 2, 1]);
    const second = await playerNames([2]);
    expect([...first]).toEqual([
      [1, 'P1'],
      [2, 'P2'],
    ]);
    expect(second.get(2)).toBe('P2');
    expect(urls).toEqual(['/api/v1/players/1', '/api/v1/players/2']);
  });
});

describe('classifyLoadFailure', () => {
  const body = (code: string, details: unknown = null) => ({
    code,
    message: 'm',
    details,
    request_id: 'r',
  });
  it('tells permission, re-auth, session, filter and outage apart', () => {
    expect(
      classifyLoadFailure(apiError(403, body('forbidden', { permission: 'history:read' }))),
    ).toEqual({
      kind: 'forbidden',
      permission: 'history:read',
    });
    expect(
      classifyLoadFailure(apiError(403, body('reauth_required', { permission: 'x' }))),
    ).toEqual({
      kind: 'reauth',
      permission: 'x',
    });
    expect(classifyLoadFailure(apiError(401, ''))).toEqual({ kind: 'unauthenticated' });
    expect(classifyLoadFailure(apiError(400, body('date_range_too_long')))).toMatchObject({
      kind: 'invalid',
      code: 'date_range_too_long',
    });
    expect(classifyLoadFailure(apiError(502, body('bad_gateway')))).toMatchObject({
      kind: 'error',
      requestId: 'r',
    });
    expect(classifyLoadFailure(new TypeError('Failed to fetch'))).toMatchObject({
      kind: 'error',
      requestId: null,
    });
  });
});
