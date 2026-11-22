// @vitest-environment happy-dom
// Wiring of the log source notice into the dossier: the server list feeds the weapon and vehicle
// tabs, which are not split per server, so «все серверы» gets the shared wording (#175).
import { LOG_SOURCE_ERROR_REASONS } from '@squad/shared-config';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DossierSection } from './DossierSection';
import type { DossierResponse } from './dossier';

vi.mock('./DossierSkillChart', () => ({ default: () => null }));
vi.mock('@/lib/me-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/me-context')>()),
  useMe: () => ({ me: { permissions: [] }, loading: false, refresh: async () => {} }),
}));

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';
const BROKEN = '11111111-1111-1111-1111-111111111111';
const HEALTHY = '22222222-2222-2222-2222-222222222222';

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

const EMPTY_DOSSIER: DossierResponse = {
  skill: {
    kills: 0,
    deaths: 0,
    kd: 0,
    teamkills: 0,
    revives: 0,
    damage_dealt: null,
    online_seconds: 0,
    matches: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    winrate: null,
  },
  kd_trend: [],
  weapons: [],
  weapons_total: 0,
  vehicles: [],
  vehicle_kills: [],
  kits: [],
  period: 'all',
  server_id: null,
};

const BROKEN_NOTICE = new RegExp(`«Alpha»: ${LOG_SOURCE_ERROR_REASONS.authFailed}`);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Picks the server on the skill tab, where the selector lives, then opens `name`. */
async function openTab(name: 'Оружие' | 'Техника', serverId = 'all') {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/dossier')) {
        return Promise.resolve(new Response(JSON.stringify(EMPTY_DOSSIER), { status: 200 }));
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(new Response(JSON.stringify({ items: SERVERS }), { status: 200 }));
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  render(<DossierSection playerId={PLAYER_ID} />);
  fireEvent.change(await screen.findByLabelText('Сервер'), { target: { value: serverId } });
  fireEvent.click(
    within(screen.getByRole('tablist', { name: 'Раздел досье' })).getByRole('tab', { name }),
  );
}

describe.each([
  ['Оружие', 'Нет данных по оружию.'],
  ['Техника', 'Нет данных по технике.'],
] as const)('DossierSection %s tab — log source notice', (tab, genericTitle) => {
  it('lists the broken server in the shared wording for «все серверы»', async () => {
    await openTab(tab);

    expect(
      await screen.findByText(/Статистика по оружию и технике общая для всех серверов/),
    ).toBeInTheDocument();
    expect(screen.getByText(BROKEN_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(genericTitle)).toBeNull();
  });

  it('names only the chosen server, without the shared wording, once one is selected', async () => {
    await openTab(tab, BROKEN);

    expect(await screen.findByText(BROKEN_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(/Статистика по оружию и технике общая/)).toBeNull();
  });

  it('shows the generic text when the chosen server is healthy', async () => {
    await openTab(tab, HEALTHY);

    expect(await screen.findByText(genericTitle)).toBeInTheDocument();
    expect(screen.queryByText(BROKEN_NOTICE)).toBeNull();
  });
});
