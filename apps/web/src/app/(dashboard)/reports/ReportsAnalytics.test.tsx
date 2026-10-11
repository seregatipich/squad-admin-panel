// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportAnalytics } from './analytics-data';
import { ReportsAnalytics } from './ReportsAnalytics';

const FIXTURE: ReportAnalytics = {
  server_id: null,
  from: '2026-06-01T00:00:00.000Z',
  to: '2026-07-01T00:00:00.000Z',
  summary: {
    total: 12,
    by_status: { pending: 2, in_review: 1, resolved: 7, rejected: 2 },
    avg_resolution_seconds: 3600,
    median_resolution_seconds: 1800,
  },
  trend: [
    { day: '2026-06-28', count: 3 },
    { day: '2026-06-29', count: 5 },
  ],
  by_server: [{ server_id: 'srv-1', server_name: 'Server 1', total: 12, resolved: 7, rejected: 2 }],
  by_handler: [
    {
      player_id: 'handler-1',
      name: 'ModOne',
      handled: 9,
      resolved: 7,
      rejected: 2,
      avg_resolution_seconds: 3600,
    },
  ],
  top_targets: [
    { player_id: 'target-1', name: 'CheaterGuy', count_30d: 2, count_90d: 4 },
    { player_id: 'target-2', name: 'MinorOffender', count_30d: 1, count_90d: 1 },
  ],
  top_reporters: [
    {
      player_id: 'reporter-1',
      name: 'TrustedReporter',
      total: 10,
      resolved: 9,
      rejected: 1,
      confirmed: 6,
      accuracy: 0.6667,
      trusted: true,
      spam_flagged: false,
    },
    {
      player_id: 'reporter-2',
      name: 'SpamReporter',
      total: 6,
      resolved: 0,
      rejected: 6,
      confirmed: 0,
      accuracy: 0,
      trusted: false,
      spam_flagged: true,
    },
  ],
};

function mockFetch(status: number, body: unknown) {
  return vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ReportsAnalytics', () => {
  it('renders stat tiles, trust badges, and the recidivist highlight from a fixture payload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify(FIXTURE), { status: 200 }));
      }),
    );

    render(<ReportsAnalytics />);

    await waitFor(() => expect(screen.getByText('12')).toBeInTheDocument());

    expect(screen.getByText('Доверенный')).toBeInTheDocument();
    expect(screen.getByText('Спам')).toBeInTheDocument();
    expect(screen.getByText('4 жалобы за 90 дн')).toBeInTheDocument();
    // The non-recidivist target renders its raw count, not the badge.
    expect(screen.getByText('MinorOffender')).toBeInTheDocument();
  });

  it('names the SLA chart after moderators, because only they carry a resolution time', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify(FIXTURE), { status: 200 }));
      }),
    );

    render(<ReportsAnalytics />);

    await waitFor(() =>
      expect(screen.getByText('Среднее время решения по модераторам (SLA)')).toBeInTheDocument(),
    );
    expect(screen.queryByText(/по серверам/)).not.toBeInTheDocument();
  });

  it('still draws the SLA chart when no server has reports but a moderator has resolved some', async () => {
    // The chart used to be gated on `by_server`, which carries no
    // `avg_resolution_seconds` at all — so this payload hid a chart that had
    // every number it needed.
    const handlersOnly: ReportAnalytics = { ...FIXTURE, by_server: [] };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify(handlersOnly), { status: 200 }));
      }),
    );

    render(<ReportsAnalytics />);

    await waitFor(() =>
      expect(screen.getByText('Среднее время решения по модераторам (SLA)')).toBeInTheDocument(),
    );
  });

  it('renders nothing when the analytics endpoint responds 403', async () => {
    vi.stubGlobal('fetch', mockFetch(403, { error: 'forbidden' }));

    const { container } = render(<ReportsAnalytics />);

    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});

const SERVERS = {
  items: [
    { id: 'srv-1', display_name: 'Сервер 1' },
    { id: 'srv-2', display_name: 'Сервер 2' },
  ],
};

function analyticsUrl(calls: string[], index: number): URL {
  const url = calls.filter((entry) => entry.startsWith('/api/v1/analytics/reports'))[index];
  return new URL(url ?? '', 'http://panel.local');
}

describe('ReportsAnalytics loading', () => {
  it('offers a retry after a failed load and shows the data once it succeeds', async () => {
    let analyticsCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify(SERVERS), { status: 200 }));
        }
        analyticsCalls += 1;
        return Promise.resolve(
          analyticsCalls === 1
            ? new Response('boom', { status: 500 })
            : new Response(JSON.stringify(FIXTURE), { status: 200 }),
        );
      }),
    );

    render(<ReportsAnalytics />);
    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    await waitFor(() => expect(screen.getByText('12')).toBeInTheDocument());
    expect(screen.queryByText('Не удалось загрузить аналитику')).not.toBeInTheDocument();
  });

  it('keeps the newest answer when an older request resolves last', async () => {
    let releaseStale: (response: Response) => void = () => {};
    let analyticsCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify(SERVERS), { status: 200 }));
        }
        analyticsCalls += 1;
        if (analyticsCalls === 2) {
          return new Promise<Response>((resolve) => {
            releaseStale = resolve;
          });
        }
        const total = analyticsCalls === 1 ? 5 : 7;
        return Promise.resolve(
          new Response(JSON.stringify({ ...FIXTURE, summary: { ...FIXTURE.summary, total } }), {
            status: 200,
          }),
        );
      }),
    );

    render(<ReportsAnalytics />);
    await screen.findByText('5');
    await screen.findByRole('option', { name: 'Сервер 1' });
    fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: 'srv-1' } });
    await waitFor(() => expect(analyticsCalls).toBe(2));
    fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: 'srv-2' } });
    await screen.findByText('7');

    await act(async () => {
      releaseStale(
        new Response(JSON.stringify({ ...FIXTURE, summary: { ...FIXTURE.summary, total: 99 } }), {
          status: 200,
        }),
      );
    });

    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.queryByText('99')).not.toBeInTheDocument();
  });

  it('moves the window end forward on every load instead of freezing it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-07-10T10:00:00.000Z'));
      const calls: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const url = String(input);
          calls.push(url);
          const body = url.startsWith('/api/v1/servers') ? SERVERS : FIXTURE;
          return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
        }),
      );

      render(<ReportsAnalytics />);
      await screen.findByText('12');
      await screen.findByRole('option', { name: 'Сервер 1' });
      vi.setSystemTime(new Date('2026-07-10T10:30:00.000Z'));
      fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: 'srv-1' } });

      await waitFor(() =>
        expect(calls.filter((url) => url.startsWith('/api/v1/analytics/reports'))).toHaveLength(2),
      );
      expect(analyticsUrl(calls, 0).searchParams.get('to')).toBe('2026-07-10T10:00:00.000Z');
      expect(analyticsUrl(calls, 1).searchParams.get('to')).toBe('2026-07-10T10:30:00.000Z');
      await waitFor(() => {
        const csv = screen.getByRole('link', { name: 'Скачать CSV' }).getAttribute('href') ?? '';
        expect(new URL(csv, 'http://panel.local').searchParams.get('to')).toBe(
          '2026-07-10T10:30:00.000Z',
        );
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not chart a moderator who has resolved nothing as an instant 0 s response', async () => {
    const noResolutions: ReportAnalytics = {
      ...FIXTURE,
      by_handler: [
        {
          player_id: 'handler-2',
          name: 'Newcomer',
          handled: 1,
          resolved: 0,
          rejected: 0,
          avg_resolution_seconds: null,
        },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const body = String(input).startsWith('/api/v1/servers') ? SERVERS : noResolutions;
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }),
    );

    render(<ReportsAnalytics />);

    await screen.findByText('12');
    expect(
      screen.queryByText('Среднее время решения по модераторам (SLA)'),
    ).not.toBeInTheDocument();
  });
});
