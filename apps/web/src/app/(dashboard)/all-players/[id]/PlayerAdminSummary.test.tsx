// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatDateTimeRu } from '@/lib/format';
import {
  buildModerationSummaryApiPath,
  type ModerationSummary,
  PlayerAdminSummary,
  parseModerationSummary,
} from './PlayerAdminSummary';

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';
const TEST_TIMEOUT_MS = 15_000;

const SUMMARY: ModerationSummary = {
  warn: { total: 3, last_30d: 1 },
  kick: { total: 0, last_30d: 0 },
  ban: { total: 1, last_30d: 1 },
  active_ban: { permanent: false },
  last_action: {
    action_type: 'ban',
    reason: 'читы',
    created_at: '2026-10-17T10:00:00.000Z',
  },
};

function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn((_input: RequestInfo | URL) =>
    Promise.resolve(new Response(JSON.stringify(body), { status })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('parseModerationSummary', () => {
  it('accepts the API body, with and without a ban and a last action', () => {
    expect(parseModerationSummary(SUMMARY)).toEqual(SUMMARY);
    const clean = { ...SUMMARY, active_ban: null, last_action: null };
    expect(parseModerationSummary(clean)).toEqual(clean);
  });

  it.each([
    ['not an object', null],
    ['a tally without last_30d', { ...SUMMARY, warn: { total: 1 } }],
    [
      'an unknown action type',
      { ...SUMMARY, last_action: { ...SUMMARY.last_action, action_type: 'note' } },
    ],
    ['a malformed ban', { ...SUMMARY, active_ban: { permanent: 'yes' } }],
  ])('rejects %s', (_label, body) => {
    expect(parseModerationSummary(body)).toBeNull();
  });
});

describe('PlayerAdminSummary', () => {
  it(
    'shows the ban in force, the counters with their 30-day line and the latest sanction',
    async () => {
      const fetchMock = stubFetch(200, SUMMARY);
      render(<PlayerAdminSummary playerId={PLAYER_ID} />);

      expect(await screen.findByText('Забанен')).toBeInTheDocument();
      expect(screen.getByText('Предупреждения')).toBeInTheDocument();
      expect(screen.getByText('3')).toBeInTheDocument();
      expect(screen.getAllByText('30 дней: 1')).toHaveLength(2);
      expect(
        screen.getByText(`Бан · ${formatDateTimeRu(SUMMARY.last_action?.created_at ?? '')} · читы`),
      ).toBeInTheDocument();
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(buildModerationSummaryApiPath(PLAYER_ID));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'says a permanent ban is permanent',
    async () => {
      stubFetch(200, { ...SUMMARY, active_ban: { permanent: true } });
      render(<PlayerAdminSummary playerId={PLAYER_ID} />);
      expect(await screen.findByText('Забанен навсегда')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reads as clean for a player with no sanctions',
    async () => {
      stubFetch(200, {
        warn: { total: 0, last_30d: 0 },
        kick: { total: 0, last_30d: 0 },
        ban: { total: 0, last_30d: 0 },
        active_ban: null,
        last_action: null,
      });
      render(<PlayerAdminSummary playerId={PLAYER_ID} />);
      expect(await screen.findByText('Не забанен')).toBeInTheDocument();
      expect(screen.getByText('Наказаний нет.')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a malformed body as a load error with a retry',
    async () => {
      stubFetch(200, { warn: 1 });
      render(<PlayerAdminSummary playerId={PLAYER_ID} />);
      expect(await screen.findByText('Не удалось загрузить сводку')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'renders nothing for a viewer the API refuses',
    async () => {
      const fetchMock = stubFetch(403, { error: 'forbidden' });
      const { container } = render(<PlayerAdminSummary playerId={PLAYER_ID} />);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
    },
    TEST_TIMEOUT_MS,
  );
});
