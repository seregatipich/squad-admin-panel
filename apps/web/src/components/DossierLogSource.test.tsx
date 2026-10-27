// @vitest-environment happy-dom
import type { LogSourceState } from '@squad/shared-types';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DossierKitsTab } from './DossierKitsTab';
import { DossierVehiclesTab } from './DossierVehiclesTab';
import { DossierWeaponsTab } from './DossierWeaponsTab';
import type { LogSourceServer } from './LogSourceNotice';

vi.mock('@/lib/me-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/me-context')>()),
  useMe: () => ({
    me: { permissions: ['server:edit_settings'] },
    loading: false,
    refresh: async () => {},
  }),
}));

afterEach(cleanup);

const STATES: LogSourceState[] = [
  'not_configured',
  'disabled',
  'no_report',
  'connecting',
  'error',
  'stale',
];

function serverIn(state: LogSourceState): LogSourceServer {
  return {
    id: 'srv-1',
    name: 'Alpha',
    logSource: { state, last_line_at: '2026-09-15T10:00:00.000Z', error: 'Permission denied' },
  };
}

const TABS: Array<
  [string, (servers: LogSourceServer[], shared?: boolean) => React.ReactElement, string]
> = [
  [
    'weapons',
    (servers, shared) => (
      <DossierWeaponsTab
        weapons={[]}
        weaponsTotal={0}
        logSourceServers={servers}
        logSourceShared={shared}
      />
    ),
    'Нет данных по оружию.',
  ],
  [
    'vehicles',
    (servers, shared) => (
      <DossierVehiclesTab
        vehicles={[]}
        vehicleKills={[]}
        logSourceServers={servers}
        logSourceShared={shared}
      />
    ),
    'Нет данных по технике.',
  ],
  [
    'kits',
    (servers) => <DossierKitsTab kits={[]} logSourceServers={servers} />,
    'Нет данных по китам.',
  ],
];

describe.each(TABS)('Dossier %s tab — log source notice', (_name, tab, genericTitle) => {
  it.each(STATES)('explains the %s state instead of the generic text', (state) => {
    render(tab([serverIn(state)]));

    expect(screen.queryByText(genericTitle)).toBeNull();
    expect(screen.getByText(/Alpha|worker-log-ingest/)).toBeInTheDocument();
  });

  it('keeps the generic text for a connected source', () => {
    render(tab([serverIn('connected')]));

    expect(screen.getByText(genericTitle)).toBeInTheDocument();
  });

  it('keeps the generic text when no server is passed', () => {
    render(tab([]));

    expect(screen.getByText(genericTitle)).toBeInTheDocument();
  });
});

describe('Dossier weapons and vehicles tabs — all servers', () => {
  it.each([
    ['weapons', TABS[0]],
    ['vehicles', TABS[1]],
  ] as const)(
    'the %s tab lists unhealthy servers without attributing them to the player',
    (_name, entry) => {
      render(entry?.[1]([serverIn('not_configured')], true) as React.ReactElement);

      expect(
        screen.getByText(/Статистика по оружию и технике общая для всех серверов/),
      ).toBeInTheDocument();
      expect(screen.getByText(/«Alpha»: источник логов не настроен/)).toBeInTheDocument();
      expect(screen.queryByText(/этого игрока|игрок играл/)).toBeNull();
    },
  );
});
