// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addClanMembers,
  listClanMembers,
  listClans,
  parsePlayerList,
  removeClanMember,
  updateClan,
} from './clans';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

function stub() {
  const fetchMock = vi.fn(async () => json({ items: [], next_cursor: null }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const call = (fetchMock: ReturnType<typeof stub>, index = 0) =>
  fetchMock.mock.calls[index] as unknown as [string, RequestInit];

describe('clans data', () => {
  it('lists clans with only source, cursor and limit', async () => {
    const fetchMock = stub();
    await listClans({ source: 'panel', cursor: 'c', limit: 100 });
    expect(call(fetchMock)[0]).toBe('/api/v1/clans?source=panel&cursor=c&limit=100');
  });

  it('pages members by cursor and limit', async () => {
    const fetchMock = stub();
    await listClanMembers(7, { limit: 100 });
    expect(call(fetchMock)[0]).toBe('/api/v1/clans/7/members?limit=100');
  });

  it('adds members as { players } and removes one by player id', async () => {
    const fetchMock = stub();
    await addClanMembers(7, ['76561198000000001', '42']);
    expect(call(fetchMock)[0]).toBe('/api/v1/clans/7/members');
    expect(JSON.parse(String(call(fetchMock)[1].body))).toEqual({
      players: ['76561198000000001', '42'],
    });
    await removeClanMember(7, 42);
    expect(call(fetchMock, 1)[0]).toBe('/api/v1/clans/7/members/42');
    expect(call(fetchMock, 1)[1].method).toBe('DELETE');
  });

  it('sends a null priority to end it', async () => {
    const fetchMock = stub();
    await updateClan(7, { priority_expires_at: null });
    expect(call(fetchMock)[1].method).toBe('PATCH');
    expect(JSON.parse(String(call(fetchMock)[1].body))).toEqual({ priority_expires_at: null });
  });

  it('splits a pasted player list and drops duplicates', () => {
    expect(parsePlayerList(' 1, 2\n2 ;3\t\n')).toEqual(['1', '2', '3']);
    expect(parsePlayerList('  ')).toEqual([]);
  });
});
