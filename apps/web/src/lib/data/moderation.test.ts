import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMark,
  createNote,
  deleteNote,
  listMarks,
  listModerationActions,
  listNotes,
  removeMark,
  revertModerationAction,
  updateNote,
} from './moderation';

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function stubFetch(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://panel.test');
      const call = {
        method: init?.method ?? 'GET',
        url: url.pathname + url.search,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      return Promise.resolve(answer(call));
    }),
  );
  return calls;
}

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe('player moderation records', () => {
  it('reads and edits notes with the backend shapes', async () => {
    const calls = stubFetch((call) =>
      call.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : ok({ items: [], next_cursor: null }),
    );
    await listNotes(1002, { limit: 20 });
    await createNote('76561198000733103', 'текст');
    await updateNote(11, 'исправлено');
    await expect(deleteNote(11)).resolves.toBeUndefined();
    expect(calls).toEqual([
      { method: 'GET', url: '/api/v1/players/1002/notes?limit=20', body: undefined },
      { method: 'POST', url: '/api/v1/players/76561198000733103/notes', body: { body: 'текст' } },
      { method: 'PATCH', url: '/api/v1/notes/11', body: { body: 'исправлено' } },
      { method: 'DELETE', url: '/api/v1/notes/11', body: undefined },
    ]);
  });

  it('lists marks unpaged, creates one and removes it with a reason', async () => {
    const calls = stubFetch(() => ok({ items: [{ id: 21 }] }));
    expect(await listMarks(1002, { all: true })).toEqual([{ id: 21 }]);
    await listMarks(1002);
    await createMark(1002, { markType: 'toxic', comment: '  ' });
    await removeMark(1002, 21, 'ошибка');
    expect(calls).toEqual([
      { method: 'GET', url: '/api/v1/players/1002/marks?all=true', body: undefined },
      { method: 'GET', url: '/api/v1/players/1002/marks', body: undefined },
      { method: 'POST', url: '/api/v1/players/1002/marks', body: { mark_type: 'toxic' } },
      { method: 'DELETE', url: '/api/v1/players/1002/marks/21', body: { reason: 'ошибка' } },
    ]);
  });

  it('pages the moderation journal and reverts an action with a reason', async () => {
    const calls = stubFetch(() => ok({ items: [], next_cursor: null }));
    await listModerationActions(1002, { cursor: 'c' });
    await revertModerationAction(31, 'ошибка');
    expect(calls).toEqual([
      { method: 'GET', url: '/api/v1/players/1002/moderation-actions?cursor=c', body: undefined },
      { method: 'POST', url: '/api/v1/moderation-actions/31/revert', body: { reason: 'ошибка' } },
    ]);
  });
});
