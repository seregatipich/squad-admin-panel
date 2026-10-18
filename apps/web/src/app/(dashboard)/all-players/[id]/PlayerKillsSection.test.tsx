// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatDateTimeRu } from '@/lib/format';
import {
  buildCombatLogKillsHref,
  buildPlayerKillsApiPath,
  PLAYER_KILLS_LIMIT,
  PlayerKillsSection,
  parsePlayerKillsResponse,
} from './PlayerKillsSection';

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';
const VICTIM_ID = 'b1e2c3d4-0000-0000-0000-000000000002';
const TEST_TIMEOUT_MS = 15_000;

const KILL = {
  id: 41,
  eventType: 'death',
  weapon: 'BP_M4_M68',
  isTeamkill: false,
  occurredAt: '2026-10-18T12:00:00.000Z',
  attacker: { player_id: PLAYER_ID, current_name: 'Shooter' },
  victim: { player_id: VICTIM_ID, current_name: 'Target' },
};

function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('buildPlayerKillsApiPath', () => {
  it('asks for the latest deaths the player caused, teamkills excluded', () => {
    const url = new URL(buildPlayerKillsApiPath(PLAYER_ID), 'http://panel');
    expect(url.pathname).toBe('/api/v1/combat-events');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      attackerPlayerId: PLAYER_ID,
      type: 'death',
      excludeTeamkills: 'true',
      limit: String(PLAYER_KILLS_LIMIT),
    });
  });

  it('links to the combat log on its default «Убийства» facet for this attacker', () => {
    expect(buildCombatLogKillsHref(PLAYER_ID)).toBe(`/combat-log?attackerPlayerId=${PLAYER_ID}`);
  });
});

describe('parsePlayerKillsResponse', () => {
  it('accepts a combat-events page, including an unknown victim', () => {
    const rows = [KILL, { ...KILL, id: 42, weapon: null, victim: null }];
    expect(parsePlayerKillsResponse({ rows, nextCursor: null, approxTotal: 2 })).toEqual(rows);
  });

  it.each([
    ['not an object', 'rows'],
    ['no rows', { nextCursor: null }],
    ['a row without a time', { rows: [{ ...KILL, occurredAt: undefined }] }],
    ['a victim without an id', { rows: [{ ...KILL, victim: { current_name: 'x' } }] }],
  ])('rejects %s', (_label, body) => {
    expect(parsePlayerKillsResponse(body)).toBeNull();
  });
});

describe('PlayerKillsSection', () => {
  it(
    'lists each kill with a link to the victim, the weapon and the time',
    async () => {
      const fetchMock = stubFetch(200, { rows: [KILL], nextCursor: null, approxTotal: 1 });
      render(<PlayerKillsSection playerId={PLAYER_ID} />);

      const list = await screen.findByRole('list', { name: 'Последние убийства' });
      expect(within(list).getByRole('link', { name: 'Target' })).toHaveAttribute(
        'href',
        `/all-players/${VICTIM_ID}`,
      );
      expect(within(list).getByText('BP_M4_M68')).toBeInTheDocument();
      expect(within(list).getByText(formatDateTimeRu(KILL.occurredAt))).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Боевой лог' })).toHaveAttribute(
        'href',
        buildCombatLogKillsHref(PLAYER_ID),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'says so when the player has no kills',
    async () => {
      stubFetch(200, { rows: [], nextCursor: null, approxTotal: 0 });
      render(<PlayerKillsSection playerId={PLAYER_ID} />);
      expect(await screen.findByText('Убийств нет')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a malformed body as a load error with a retry',
    async () => {
      stubFetch(200, { rows: [{ id: 'x' }] });
      render(<PlayerKillsSection playerId={PLAYER_ID} />);
      expect(await screen.findByText('Не удалось загрузить убийства')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'renders nothing for a viewer the API refuses',
    async () => {
      const fetchMock = stubFetch(403, { error: 'forbidden' });
      const { container } = render(<PlayerKillsSection playerId={PLAYER_ID} />);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
    },
    TEST_TIMEOUT_MS,
  );
});
