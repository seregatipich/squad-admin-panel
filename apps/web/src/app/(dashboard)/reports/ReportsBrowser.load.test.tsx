// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let currentParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/reports'),
  useRouter: vi.fn(() => ({ replace: vi.fn() })),
  useSearchParams: vi.fn(() => currentParams),
}));
const liveHandlers = new Map<string, (event: unknown) => void>();
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: (type: string, handler: (event: unknown) => void) => {
    liveHandlers.set(type, handler);
  },
}));
vi.mock('./ReportsAnalytics', () => ({ ReportsAnalytics: () => null }));

import { ReportsBrowser } from './ReportsBrowser';

function report(id: string, body: string, status: 'pending' | 'resolved' = 'pending') {
  return {
    id,
    server_id: 'server-1',
    reporter_player_id: 'reporter-1',
    target_player_id: `target-${id}`,
    target_raw: null,
    body,
    source: 'ui' as const,
    status,
    handler_player_id: null,
    resolution_note: null,
    created_at: '2026-07-01T00:00:00.000Z',
    claimed_at: null,
    resolved_at: null,
    server_name: 'Test server',
    server_slug: 'test-server',
    reporter_name: 'Жалобщик',
    target_name: `Нарушитель ${id}`,
    handler_name: null,
    evidence: [],
    evidence_count: 0,
    reporter_trusted: false,
    reporter_spam_flagged: false,
    target_report_count_90d: 0,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  cleanup();
  liveHandlers.clear();
  currentParams = new URLSearchParams();
  vi.unstubAllGlobals();
});

describe('ReportsBrowser request ordering', () => {
  it('keeps the list of the newest filter when an older request answers last', async () => {
    let releaseAll: (response: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/me') return Promise.resolve(json({ can_handle_reports: false }));
        if (url.includes('status=pending')) {
          return Promise.resolve(json({ items: [report('p1', 'Ожидающая жалоба')], total: 1 }));
        }
        return new Promise<Response>((resolve) => {
          releaseAll = resolve;
        });
      }),
    );

    const { rerender } = render(<ReportsBrowser />);
    await waitFor(() => expect(screen.getByText('Загрузка жалоб')).toBeInTheDocument());
    currentParams = new URLSearchParams('status=pending');
    rerender(<ReportsBrowser />);
    expect(await screen.findByText('Ожидающая жалоба')).toBeInTheDocument();

    await act(async () => {
      releaseAll(json({ items: [report('r1', 'Решённая жалоба', 'resolved')], total: 1 }));
    });

    expect(screen.getByText('Ожидающая жалоба')).toBeInTheDocument();
    expect(screen.queryByText('Решённая жалоба')).not.toBeInTheDocument();
  });
});

describe('ReportsBrowser failed load', () => {
  it('shows a Russian error and never the «Жалоб нет» empty state beside it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input) === '/api/v1/me'
          ? Promise.resolve(json({ can_handle_reports: false }))
          : Promise.resolve(json({ error: 'boom' }, 500)),
      ),
    );

    render(<ReportsBrowser />);

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText('Жалоб нет')).not.toBeInTheDocument();
  });
});

describe('ReportsBrowser live updates', () => {
  it('drops a row that left the filter from the list and from the total', async () => {
    currentParams = new URLSearchParams('status=pending');
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input) === '/api/v1/me'
          ? Promise.resolve(json({ can_handle_reports: false }))
          : Promise.resolve(
              json({
                items: [report('a', 'Первая жалоба'), report('b', 'Вторая жалоба')],
                total: 2,
              }),
            ),
      ),
    );
    render(<ReportsBrowser />);
    await screen.findByText('Первая жалоба');
    expect(screen.getByText('Найдено: 2')).toBeInTheDocument();

    await act(async () => {
      liveHandlers.get('report.updated')?.({
        data: { report: { id: 'a', status: 'resolved' } },
      });
    });

    expect(screen.queryByText('Первая жалоба')).not.toBeInTheDocument();
    expect(screen.getByText('Вторая жалоба')).toBeInTheDocument();
    expect(screen.getByText('Найдено: 1')).toBeInTheDocument();
  });
});
