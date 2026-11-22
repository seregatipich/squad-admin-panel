// @vitest-environment happy-dom
// Wiring of the log source notice into the statistics page: the servers come from the server list
// and the committed server selection scopes them (#175).
import { LOG_SOURCE_ERROR_REASONS } from '@squad/shared-config';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() })),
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
vi.mock('@/lib/me-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/me-context')>()),
  useMe: () => ({ me: { permissions: [] }, loading: false, refresh: async () => {} }),
}));

import type { StatisticsResponse, StatisticsSeries } from './helpers';
import { StatisticsBrowser } from './StatisticsBrowser';

const BROKEN = '019e0000-0000-7000-8000-0000000000a1';
const HEALTHY = '019e0000-0000-7000-8000-0000000000b2';
const BROKEN_NOTICE = new RegExp(`«Alpha»: ${LOG_SOURCE_ERROR_REASONS.authFailed}`);

const SERVERS = [
  {
    id: BROKEN,
    display_name: 'Alpha',
    slug: 'alpha',
    log_source: { state: 'error', last_line_at: null, error: LOG_SOURCE_ERROR_REASONS.authFailed },
  },
  {
    id: HEALTHY,
    display_name: 'Bravo',
    slug: 'bravo',
    log_source: { state: 'connected', last_line_at: null, error: null },
  },
];

const EMPTY_SERIES: StatisticsSeries = {
  by_server: [],
  totals: [],
  kpi: { avg: 0, max: 0, total: 0 },
};

const STATISTICS: StatisticsResponse = {
  from: '2026-07-01T00:00:00.000Z',
  to: '2026-07-02T23:59:59.999Z',
  days: [],
  servers: SERVERS.map((server) => ({ server_id: server.id, display_name: server.display_name })),
  population: {
    avg_online: EMPTY_SERIES,
    peak_online: EMPTY_SERIES,
    avg_queue: EMPTY_SERIES,
    by_hour: EMPTY_SERIES,
    by_weekday: EMPTY_SERIES,
  },
  matches: { by_day: EMPTY_SERIES, modes: [], maps: [] },
  community: { new_players: EMPTY_SERIES, chat_messages: EMPTY_SERIES, teamkills: EMPTY_SERIES },
  moderation: {
    punishments: EMPTY_SERIES,
    avg_admins: EMPTY_SERIES,
    peak_admins: EMPTY_SERIES,
  },
};

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = String(input);
      if (url.startsWith('/api/v1/statistics')) {
        return Promise.resolve(new Response(JSON.stringify(STATISTICS), { status: 200 }));
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(new Response(JSON.stringify({ items: SERVERS }), { status: 200 }));
      }
      return Promise.resolve(new Response('nf', { status: 404 }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function selectServer(label: string) {
  const server = SERVERS.find((item) => item.display_name === label);
  if (!server) throw new Error(`unknown server ${label}`);
  // The statistics page picks one server from a plain select (the redesign dropped the
  // multi-select dropdown); the choice is committed at once.
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: server.id } });
  });
}

describe('StatisticsBrowser — log source notice', () => {
  it('names the broken external server among all servers', async () => {
    await act(async () => {
      render(<StatisticsBrowser />);
    });

    expect(await screen.findByText(BROKEN_NOTICE)).toBeInTheDocument();
  });

  it('keeps the notice when the selection is the broken server alone', async () => {
    await act(async () => {
      render(<StatisticsBrowser />);
    });
    await screen.findByText(BROKEN_NOTICE);

    await selectServer('Alpha');

    expect(await screen.findByText(BROKEN_NOTICE)).toBeInTheDocument();
  });

  it('drops the notice once the selection is a healthy server', async () => {
    await act(async () => {
      render(<StatisticsBrowser />);
    });
    await screen.findByText(BROKEN_NOTICE);

    await selectServer('Bravo');

    await vi.waitFor(() => expect(screen.queryByText(BROKEN_NOTICE)).toBeNull());
  });
});
