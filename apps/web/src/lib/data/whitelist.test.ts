// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addWhitelistMember,
  applyForWhitelist,
  approveWhitelistRequest,
  listWhitelistMembers,
  listWhitelistRequests,
  rejectWhitelistRequest,
  removeWhitelistMember,
} from './whitelist';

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
const bodyOf = (fetchMock: ReturnType<typeof stub>, index = 0) =>
  JSON.parse(String(call(fetchMock, index)[1].body));

describe('whitelist data', () => {
  it('lists requests with only the contract keys', async () => {
    const fetchMock = stub();
    await listWhitelistRequests({ state: 'pending', serverId: 's-1', cursor: 'c', limit: 50 });
    expect(call(fetchMock)[0]).toBe(
      '/api/v1/whitelist?cursor=c&limit=50&state=pending&server_id=s-1',
    );
    await listWhitelistRequests();
    expect(call(fetchMock, 1)[0]).toBe('/api/v1/whitelist');
  });

  it('approves with an end date and rejects with a comment', async () => {
    const fetchMock = stub();
    await approveWhitelistRequest(5, { comment: null, expires_at: '2099-01-01T00:00:00.000Z' });
    expect(call(fetchMock)[0]).toBe('/api/v1/whitelist/5/approve');
    expect(call(fetchMock)[1].method).toBe('POST');
    expect(bodyOf(fetchMock)).toEqual({ comment: null, expires_at: '2099-01-01T00:00:00.000Z' });
    await rejectWhitelistRequest(5, { comment: 'нет' });
    expect(call(fetchMock, 1)[0]).toBe('/api/v1/whitelist/5/reject');
    expect(bodyOf(fetchMock, 1)).toEqual({ comment: 'нет' });
  });

  it('pages members, adds by player and removes by assignment', async () => {
    const fetchMock = stub();
    await listWhitelistMembers({ limit: 100 });
    expect(call(fetchMock)[0]).toBe('/api/v1/whitelist/members?limit=100');
    await addWhitelistMember({ player: '76561198000000001', server_id: null });
    expect(call(fetchMock, 1)[0]).toBe('/api/v1/whitelist/members');
    expect(bodyOf(fetchMock, 1)).toEqual({ player: '76561198000000001', server_id: null });
    await removeWhitelistMember(12);
    expect(call(fetchMock, 2)[0]).toBe('/api/v1/whitelist/members/12');
    expect(call(fetchMock, 2)[1].method).toBe('DELETE');
  });

  it('applies with POST /whitelist', async () => {
    const fetchMock = stub();
    await applyForWhitelist({ message: 'привет' });
    expect(call(fetchMock)[0]).toBe('/api/v1/whitelist');
    expect(call(fetchMock)[1].method).toBe('POST');
    expect(bodyOf(fetchMock)).toEqual({ message: 'привет' });
  });
});
