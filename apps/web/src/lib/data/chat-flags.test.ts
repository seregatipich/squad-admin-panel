// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createChatFlag,
  deleteChatFlag,
  listChatFlags,
  startChatReindex,
  updateChatFlag,
} from './chat-flags';

afterEach(() => vi.unstubAllGlobals());

describe('chat flag requests', () => {
  it('unwraps the list and uses the real routes and verbs', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
        return Promise.resolve(
          init?.method === 'DELETE'
            ? new Response(null, { status: 204 })
            : new Response(JSON.stringify({ items: [{ id: 1 }], job_id: 'j' })),
        );
      }),
    );
    expect(await listChatFlags()).toEqual([{ id: 1 }]);
    await createChatFlag({ kind: 'word', pattern: 'x' });
    await updateChatFlag(3, { enabled: false });
    await deleteChatFlag(3);
    expect(await startChatReindex()).toMatchObject({ job_id: 'j' });
    expect(calls).toEqual([
      'GET /api/v1/settings/chat-flag-rules',
      'POST /api/v1/settings/chat-flag-rules',
      'PATCH /api/v1/settings/chat-flag-rules/3',
      'DELETE /api/v1/settings/chat-flag-rules/3',
      'POST /api/v1/settings/chat-flag-rules/reindex',
    ]);
  });
});
