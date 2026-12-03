// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AuditPage from './page';

const LIST_ITEM = {
  id: '1',
  created_at: '2026-07-23T10:00:00Z',
  actor_kind: 'system',
  actor_player_id: null,
  actor_token_id: null,
  actor_system_label: 'panel',
  action_type: 'server.create',
  target_type: 'server',
  target_id: 'srv-1',
  status_code: 200,
  duration_ms: 5,
  context: {},
  row_hash: 'a'.repeat(64),
  prev_hash: null,
};

/** Stubs fetch: the audit list (and anything else) answers with one row. */
function stubFetch() {
  const fetchMock = vi.fn((_url: string) => {
    return Promise.resolve(new Response(JSON.stringify({ items: [LIST_ITEM] }), { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AuditPage', () => {
  it('asks garnison-backend for one cursor page by limit, and offers no chain check it lacks', async () => {
    const fetchMock = stubFetch();
    render(<AuditPage />);
    await screen.findByRole('button', { name: /Технические детали/ });

    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls).toContain('/api/v1/audit?limit=200');
    expect(urls.some((u) => u.includes('page_size') || u.includes('verify-chain'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Проверить цепочку' })).toBeNull();
  });

  it('renders a garnison-backend AuditEntryView row', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: 9,
                  at: '2026-12-03T07:44:42Z',
                  actor: 'system',
                  actor_kind: 'system',
                  actor_player_id: null,
                  actor_service_account_id: null,
                  action: 'server.create',
                  outcome: 'error',
                  server_id: null,
                  target_type: 'server',
                  target_id: 'srv-9',
                  details: {},
                },
              ],
              next_cursor: null,
            }),
            { status: 200 },
          ),
        ),
      ),
    );
    render(<AuditPage />);
    expect(await screen.findByRole('button', { name: /Технические детали/ })).toBeInTheDocument();
  });

  it('exposes the per-entry row_hash in the expanded detail', async () => {
    stubFetch();
    render(<AuditPage />);

    const details = await screen.findByRole('button', { name: /Технические детали/ });
    fireEvent.click(details);

    await waitFor(() => expect(document.body.textContent).toContain('a'.repeat(64)));
  });

  it('skips the poll tick while the tab is hidden (#488)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = stubFetch();
      render(<AuditPage />);
      await vi.waitFor(() =>
        expect(screen.getByRole('button', { name: /Технические детали/ })).toBeInTheDocument(),
      );

      const listCallsBefore = fetchMock.mock.calls.filter(([u]) =>
        String(u).startsWith('/api/v1/audit?'),
      ).length;
      expect(listCallsBefore).toBe(1);

      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      await vi.advanceTimersByTimeAsync(6000);
      await vi.advanceTimersByTimeAsync(6000);

      const listCallsWhileHidden = fetchMock.mock.calls.filter(([u]) =>
        String(u).startsWith('/api/v1/audit?'),
      ).length;
      expect(listCallsWhileHidden).toBe(listCallsBefore);

      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      await vi.advanceTimersByTimeAsync(6000);

      const listCallsAfterVisible = fetchMock.mock.calls.filter(([u]) =>
        String(u).startsWith('/api/v1/audit?'),
      ).length;
      expect(listCallsAfterVisible).toBeGreaterThan(listCallsBefore);
    } finally {
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      vi.useRealTimers();
    }
  });
});
