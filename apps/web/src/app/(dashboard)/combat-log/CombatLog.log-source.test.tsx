// @vitest-environment happy-dom
// Wiring of the log source notice into the combat log: which external servers it reads from the
// server list and how the URL's server filter scopes them (#175).
import { LOG_SOURCE_ERROR_REASONS } from '@squad/shared-config';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let currentSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: vi.fn() })),
  usePathname: vi.fn(() => '/combat-log'),
  useSearchParams: vi.fn(() => currentSearchParams),
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: () => undefined }));
vi.mock('@/lib/me-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/me-context')>()),
  useMe: () => ({ me: { permissions: [] }, loading: false, refresh: async () => {} }),
}));

import { CombatLog } from './CombatLog';
import type { CombatApiRow } from './helpers';

const BROKEN = '00000000-0000-4000-8000-0000000000a1';
const HEALTHY = '00000000-0000-4000-8000-0000000000b2';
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

function row(serverId: string): CombatApiRow {
  return {
    id: 1,
    eventType: 'death',
    serverId,
    matchId: null,
    weapon: 'BP_AK74',
    damage: null,
    attackerKit: null,
    victimKit: null,
    isTeamkill: false,
    occurredAt: '2026-09-25T10:00:00.000Z',
    attacker: null,
    victim: null,
  };
}

function renderCombatLog(search: string, rows: CombatApiRow[]) {
  currentSearchParams = new URLSearchParams(search);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/combat-events')) {
        const body = { rows, nextCursor: null, approxTotal: rows.length };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(new Response(JSON.stringify({ items: SERVERS }), { status: 200 }));
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  return render(<CombatLog />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  currentSearchParams = new URLSearchParams();
});

describe('CombatLog — log source notice', () => {
  it('names the broken external server in the empty log of all servers', async () => {
    renderCombatLog('', []);

    expect(await screen.findByText(BROKEN_NOTICE)).toBeInTheDocument();
  });

  it('keeps the notice when the log is filtered to the broken server alone', async () => {
    renderCombatLog(`server=${BROKEN}`, []);

    expect(await screen.findByText(BROKEN_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText('Нет совпадений.')).toBeNull();
  });

  it('says nothing about the broken server when the log is filtered to a healthy one', async () => {
    renderCombatLog(`server=${HEALTHY}`, []);

    expect(await screen.findByText('Нет совпадений.')).toBeInTheDocument();
    expect(screen.queryByText(BROKEN_NOTICE)).toBeNull();
  });

  it('warns above the rows of the broken server and not above those of a healthy one', async () => {
    const broken = renderCombatLog(`server=${BROKEN}`, [row(BROKEN)]);
    expect(await screen.findByText('Логи не читаются')).toBeInTheDocument();
    broken.unmount();
    cleanup();

    renderCombatLog(`server=${HEALTHY}`, [row(HEALTHY)]);
    await screen.findByRole('table', { name: 'Боевые события' });
    expect(screen.queryByText('Логи не читаются')).toBeNull();
  });
});
