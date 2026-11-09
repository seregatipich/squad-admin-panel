// @vitest-environment happy-dom
// Wiring of the log source notice into the match list: the servers come from the server list and
// the `servers` URL filter scopes them (#175).
import { LOG_SOURCE_ERROR_REASONS } from '@squad/shared-config';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let mockSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: vi.fn() })),
  usePathname: vi.fn(() => '/matches'),
  useSearchParams: vi.fn(() => mockSearchParams),
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: () => undefined }));
vi.mock('@/lib/me-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/me-context')>()),
  useMe: () => ({ me: { permissions: [] }, loading: false, refresh: async () => {} }),
}));

import type { MatchListItem } from './helpers';
import { MatchesBrowser } from './MatchesBrowser';

const BROKEN = 'srv-broken';
const HEALTHY = 'srv-healthy';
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

function match(serverId: string): MatchListItem {
  return {
    id: `m-${serverId}`,
    server_id: serverId,
    server_name: serverId,
    server_slug: serverId,
    layer: 'Gorodok_RAAS_v1',
    map: 'Gorodok',
    game_mode: 'RAAS',
    team1_faction: null,
    team2_faction: null,
    team1_tickets: null,
    team2_tickets: null,
    winner: null,
    is_seed: false,
    started_at: '2026-09-25T10:00:00.000Z',
    ended_at: '2026-09-25T10:40:00.000Z',
    duration_seconds: 2400,
    end_reason: null,
  };
}

function renderMatches(search: string, items: MatchListItem[]) {
  mockSearchParams = new URLSearchParams(search);
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/matches/count')) {
        return Promise.resolve(
          new Response(JSON.stringify({ total: items.length }), { status: 200 }),
        );
      }
      if (url.startsWith('/api/v1/matches')) {
        const body = { items, next_cursor: null };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(new Response(JSON.stringify({ items: SERVERS }), { status: 200 }));
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  return render(<MatchesBrowser />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mockSearchParams = new URLSearchParams();
});

describe('MatchesBrowser — log source notice', () => {
  it('names the broken external server in the empty list of all servers', async () => {
    renderMatches('', []);

    expect(await screen.findByText(BROKEN_NOTICE)).toBeInTheDocument();
  });

  it('keeps the notice when the list is filtered to the broken server alone', async () => {
    renderMatches(`servers=${BROKEN}`, []);

    expect(await screen.findByText(BROKEN_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText('Нет совпадений.')).toBeNull();
  });

  it('says nothing about the broken server when the list is filtered to a healthy one', async () => {
    renderMatches(`servers=${HEALTHY}`, []);

    expect(await screen.findByText('Нет совпадений.')).toBeInTheDocument();
    expect(screen.queryByText(BROKEN_NOTICE)).toBeNull();
  });

  it('warns above the matches of the broken server and not above those of a healthy one', async () => {
    const broken = renderMatches(`servers=${BROKEN}`, [match(BROKEN)]);
    expect(await screen.findByText('Логи не читаются')).toBeInTheDocument();
    broken.unmount();
    cleanup();

    renderMatches(`servers=${HEALTHY}`, [match(HEALTHY)]);
    await screen.findByRole('table', { name: 'Матчи' });
    expect(screen.queryByText('Логи не читаются')).toBeNull();
  });
});
