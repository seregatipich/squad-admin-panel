// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/statistics'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: unknown; children: ReactNode }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('next/dynamic', () => ({ default: vi.fn(() => () => null) }));

import type { StatisticsResponse, StatisticsSeries } from './helpers';
import { StatisticsBrowser } from './StatisticsBrowser';

const SERVER_A = '019e0000-0000-7000-8000-0000000000a1';
const SERVER_B = '019e0000-0000-7000-8000-0000000000b2';

function series(a: number, b: number): StatisticsSeries {
  return {
    by_server: [
      {
        server_id: SERVER_A,
        points: [
          { key: '2026-07-01', value: a },
          { key: '2026-07-02', value: a },
        ],
      },
      {
        server_id: SERVER_B,
        points: [
          { key: '2026-07-01', value: b },
          { key: '2026-07-02', value: b },
        ],
      },
    ],
    totals: [
      { key: '2026-07-01', value: a + b },
      { key: '2026-07-02', value: a + b },
    ],
    kpi: { avg: a + b, max: a + b, total: 2 * (a + b) },
  };
}

function emptySeries(): StatisticsSeries {
  return { by_server: [], totals: [], kpi: { avg: 0, max: 0, total: 0 } };
}

const FULL: StatisticsResponse = {
  from: '2026-07-01T00:00:00.000Z',
  to: '2026-07-02T23:59:59.999Z',
  days: ['2026-07-01', '2026-07-02'],
  servers: [
    { server_id: SERVER_A, display_name: 'Main' },
    { server_id: SERVER_B, display_name: 'Second' },
  ],
  population: {
    avg_online: series(10, 5),
    peak_online: series(40, 12),
    avg_queue: series(2, 0),
    by_hour: series(1, 1),
    by_weekday: series(3, 1),
  },
  matches: {
    by_day: series(5, 2),
    modes: [
      { mode: 'AAS', matches: 8 },
      { mode: 'RAAS', matches: 5 },
    ],
    maps: [
      { map: 'Narva', matches: 7 },
      { map: 'Gorodok', matches: 3 },
    ],
  },
  community: {
    new_players: series(4, 1),
    chat_messages: series(120, 30),
    teamkills: series(3, 0),
  },
  moderation: {
    punishments: series(2, 1),
    avg_admins: series(1, 0),
    peak_admins: series(3, 1),
  },
};

// Exercises the "no data" arm of every conditional: no servers in the payload,
// empty daily series, no modes and no maps.
const EMPTY: StatisticsResponse = {
  ...FULL,
  servers: [],
  days: [],
  population: {
    avg_online: emptySeries(),
    peak_online: emptySeries(),
    avg_queue: emptySeries(),
    by_hour: emptySeries(),
    by_weekday: emptySeries(),
  },
  matches: { by_day: emptySeries(), modes: [], maps: [] },
  community: {
    new_players: emptySeries(),
    chat_messages: emptySeries(),
    teamkills: emptySeries(),
  },
  moderation: {
    punishments: emptySeries(),
    avg_admins: emptySeries(),
    peak_admins: emptySeries(),
  },
};

let statisticsResponse: { status: number; body: unknown } = { status: 200, body: FULL };
let serversResponse: { status: number; body: unknown } = {
  status: 200,
  body: {
    items: [
      { id: SERVER_A, display_name: 'Main' },
      { id: SERVER_B, display_name: 'Second' },
    ],
  },
};

function installFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = String(input);
      if (url.startsWith('/api/v1/statistics')) {
        return Promise.resolve(
          new Response(JSON.stringify(statisticsResponse.body), {
            status: statisticsResponse.status,
          }),
        );
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(
          new Response(JSON.stringify(serversResponse.body), { status: serversResponse.status }),
        );
      }
      return Promise.resolve(new Response('nf', { status: 404 }));
    }),
  );
}

let createObjectURLMock: ReturnType<typeof vi.fn>;
let revokeObjectURLMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  statisticsResponse = { status: 200, body: FULL };
  serversResponse = {
    status: 200,
    body: {
      items: [
        { id: SERVER_A, display_name: 'Main' },
        { id: SERVER_B, display_name: 'Second' },
      ],
    },
  };
  installFetch();
  createObjectURLMock = vi.fn(() => 'blob:mock');
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = createObjectURLMock;
  revokeObjectURLMock = vi.fn();
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = revokeObjectURLMock;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  (URL as unknown as { createObjectURL?: unknown }).createObjectURL = undefined;
  (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL = undefined;
});

async function mount(node: ReactElement) {
  await act(async () => {
    render(node);
  });
}

describe('StatisticsBrowser — branch coverage', () => {
  it('renders every block once the post-mount range is set and data loads', async () => {
    await mount(<StatisticsBrowser />);
    expect(await screen.findByText('Население')).toBeInTheDocument();
    expect(screen.getByText('Матчи')).toBeInTheDocument();
    expect(screen.getByText('Сообщество')).toBeInTheDocument();
    expect(screen.getByText('Модерация')).toBeInTheDocument();
    expect(screen.getByText('Средний онлайн за день')).toBeInTheDocument();
    expect(screen.getByText('Онлайн по часам суток (UTC)')).toBeInTheDocument();
  });

  it('prints «Всего» only for additive series, never for averages and peaks', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    // avg_online (10 + 5 per day) is an average: a sum of it means nothing.
    expect(screen.getAllByText('Среднее 15 · Максимум 15').length).toBeGreaterThan(0);
    // by_day matches (5 + 2 per day over two days) is a counter: stacked total 14.
    expect(screen.getAllByText('Среднее 7 · Максимум 7 · Всего 14').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Среднее 15 · Максимум 15 · Всего/)).not.toBeInTheDocument();
  });

  it('renders the server legend from the payload', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    expect(screen.getAllByText('Main').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Second').length).toBeGreaterThan(0);
  });

  it('renders the ranked map bars', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Топ боевых карт');
    expect(screen.getByText('Narva')).toBeInTheDocument();
    expect(screen.getByText('Gorodok')).toBeInTheDocument();
  });

  it('falls back to the empty state for every chart when the payload is empty', async () => {
    statisticsResponse = { status: 200, body: EMPTY };
    await mount(<StatisticsBrowser />);
    expect(await screen.findByText('Ни один сервер не попал в выборку.')).toBeInTheDocument();
    // Every ChartCard, the modes doughnut and the ranked bars all fall back.
    expect(screen.getAllByText('Нет данных.').length).toBeGreaterThanOrEqual(10);
  });

  it('shows the error branch when the request fails (self-hide on 403)', async () => {
    statisticsResponse = { status: 403, body: { error: 'forbidden' } };
    await mount(<StatisticsBrowser />);
    expect(
      await screen.findByText('Недостаточно прав для просмотра статистики.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Население')).not.toBeInTheDocument();
  });

  it('does not claim «Нет данных.» on the first paint, before the range is known', () => {
    const firstPaint = renderToString(<StatisticsBrowser />);

    expect(firstPaint).not.toContain('Нет данных.');
  });

  it('shows the window the API actually served', async () => {
    await mount(<StatisticsBrowser />);

    expect(
      await screen.findByText('Данные за период: 2026-07-01 — 2026-07-02 (UTC)'),
    ).toBeInTheDocument();
  });

  it('explains a custom range longer than 92 days instead of sending it', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockClear();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'custom' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Начало периода'), {
        target: { value: '2026-01-01' },
      });
      fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-07-01' } });
    });

    expect(screen.getByText('Период не может быть длиннее 92 дней.')).toBeInTheDocument();
    expect(screen.queryByText('Население')).not.toBeInTheDocument();
    const statisticsCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).startsWith('/api/v1/statistics'),
    );
    expect(statisticsCalls).toHaveLength(0);
  });

  it('asks for both dates instead of silently using the last 30 days', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'custom' } });
    });

    expect(screen.getByText('Укажите начало и конец периода.')).toBeInTheDocument();
  });

  it('loads again once a reversed custom range is corrected', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'custom' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Начало периода'), {
        target: { value: '2026-07-05' },
      });
      fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-07-01' } });
    });
    expect(screen.getByText('Начало периода позже его конца.')).toBeInTheDocument();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-07-06' } });
    });

    expect(await screen.findByText('Население')).toBeInTheDocument();
  });

  it('exports JSON when data is present', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
  });

  it('revokes the JSON object URL later, after the download had a chance to start', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await mount(<StatisticsBrowser />);
      await screen.findByText('Население');
      fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
      expect(revokeObjectURLMock).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10_000);
      expect(revokeObjectURLMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the CSV link pointed at the same window as the loaded data', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    const csv = screen.getByRole('link', { name: 'CSV' });
    expect(csv.getAttribute('href')).toContain('format=csv');
    expect(csv.getAttribute('href')).toContain('/api/v1/statistics?from=');
  });

  it('opens the server dropdown and toggles a server on and off', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Все серверы' }));
    });
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);

    await act(async () => {
      fireEvent.click(boxes[0] as HTMLElement);
    });
    expect(await screen.findByRole('button', { name: 'Серверов: 1' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getAllByRole('checkbox')[0] as HTMLElement);
    });
    expect(await screen.findByRole('button', { name: 'Все серверы' })).toBeInTheDocument();
  });

  it('closes the server dropdown on an outside click and on Escape', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    const openDropdown = async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Все серверы' }));
      });
    };

    await openDropdown();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    await act(async () => {
      fireEvent.pointerDown(document.body);
    });
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);

    await openDropdown();
    await act(async () => {
      fireEvent.pointerDown(screen.getAllByRole('checkbox')[0] as HTMLElement);
    });
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);

    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('renders the empty-dropdown branch when no server is available', async () => {
    serversResponse = { status: 200, body: { items: [] } };
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Все серверы' }));
    });
    expect(screen.getByText('Серверов нет.')).toBeInTheDocument();
  });

  it('tolerates a failing server list', async () => {
    serversResponse = { status: 500, body: {} };
    await mount(<StatisticsBrowser />);
    expect(await screen.findByText('Население')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Все серверы' }));
    });
    expect(screen.getByText('Серверов нет.')).toBeInTheDocument();
  });

  it('reveals the custom date inputs only for the custom preset', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    expect(screen.queryByLabelText('Начало периода')).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'custom' } });
    });
    expect(screen.getByLabelText('Начало периода')).toBeInTheDocument();
    expect(screen.getByLabelText('Конец периода')).toBeInTheDocument();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Начало периода'), {
        target: { value: '2026-07-01' },
      });
      fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-07-02' } });
    });
    expect(screen.getByRole('link', { name: 'CSV' }).getAttribute('href')).toContain(
      'from=2026-07-01T00%3A00%3A00.000Z',
    );
  });

  it('refetches with a single loading state when the preset changes', async () => {
    await mount(<StatisticsBrowser />);
    await screen.findByText('Население');
    const before = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter((call) =>
      String(call[0]).startsWith('/api/v1/statistics'),
    ).length;

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'week' } });
    });

    const after = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter((call) =>
      String(call[0]).startsWith('/api/v1/statistics'),
    ).length;
    expect(after).toBe(before + 1);
  });

  it('does not refetch when the initial empty server selection debounce expires', async () => {
    vi.useFakeTimers();
    try {
      await mount(<StatisticsBrowser />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByText('Население')).toBeInTheDocument();

      const before = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter((call) =>
        String(call[0]).startsWith('/api/v1/statistics'),
      ).length;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });

      const after = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter((call) =>
        String(call[0]).startsWith('/api/v1/statistics'),
      ).length;
      expect(after).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards a stale /api/v1/statistics response that resolves after a newer request (#729)', async () => {
    // Each fetch to /api/v1/statistics is held open until the test resolves
    // it explicitly, in whatever order it chooses — mirroring the request
    // resolving after a newer, still-in-flight one.
    const pendingStats: Array<(res: Response) => void> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string) => {
        const url = String(input);
        if (url.startsWith('/api/v1/statistics')) {
          return new Promise<Response>((resolve) => pendingStats.push(resolve));
        }
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(
            new Response(JSON.stringify(serversResponse.body), { status: 200 }),
          );
        }
        return Promise.resolve(new Response('nf', { status: 404 }));
      }),
    );

    await mount(<StatisticsBrowser />);
    // Mount fired the first request (index 0); resolve it so the page settles
    // on an initial, known state before exercising the race.
    await act(async () => {
      pendingStats[0]?.(new Response(JSON.stringify(FULL), { status: 200 }));
    });
    await screen.findByText('Население');

    // Two rapid preset changes fire two more overlapping requests (index 1,
    // the older "week" request, then index 2, the newer "today" request).
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'week' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'today' } });
    });
    expect(pendingStats).toHaveLength(3);

    // Only `avg_online` differs between the two payloads — everything else
    // stays at FULL's values, some of which coincidentally share a KPI
    // number with one another, so the assertions below read the specific
    // "Средний онлайн за день" card rather than searching the whole page.
    const newer: StatisticsResponse = {
      ...FULL,
      population: { ...FULL.population, avg_online: series(1, 1) },
    };
    const stale: StatisticsResponse = {
      ...FULL,
      population: { ...FULL.population, avg_online: series(100, 50) },
    };
    function avgOnlineKpiText() {
      const card = screen.getByText('Средний онлайн за день').closest('section');
      expect(card).not.toBeNull();
      return (card as HTMLElement).querySelector('figcaption span:last-child')?.textContent ?? '';
    }

    // The newer ("today") request resolves first…
    await act(async () => {
      pendingStats[2]?.(new Response(JSON.stringify(newer), { status: 200 }));
    });
    expect(avgOnlineKpiText()).toMatch(/^Среднее 2 · Максимум 2$/);

    // …then the older, now-stale ("week") request resolves after it. It must
    // not overwrite the newer data that is already on screen.
    await act(async () => {
      pendingStats[1]?.(new Response(JSON.stringify(stale), { status: 200 }));
    });
    expect(avgOnlineKpiText()).toMatch(/^Среднее 2 · Максимум 2$/);
    expect(avgOnlineKpiText()).not.toMatch(/150/);
  });
});
