// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPlayerNames } from '@/lib/data/players';
import { json } from '@/test-support';
import { MatchCard } from './MatchCard';

const SERVER = '0a1b2c3d-0000-4000-8000-000000000001';
const MATCH = '5b0f7f0e-0000-4000-8000-0000000000aa';

const detail = {
  id: MATCH,
  server_id: SERVER,
  layer: 'Narva_RAAS_v1',
  game_mode: 'RAAS',
  started_at: '2026-12-03T10:00:00Z',
  ended_at: '2026-12-03T11:05:30Z',
  ended_normally: true,
  end_reason: 'round_ended',
  winner_team: 2,
  tickets: [0, 87],
  rns: null,
  teams: [
    { team_id: 1, faction: 'RGF' },
    { team_id: 2, faction: 'USMC' },
  ],
};

const combat = {
  kills: 7,
  deaths: 3,
  wounds_dealt: 9,
  wounds_received: 4,
  revives_given: 2,
  revives_received: 1,
  teamkills: 1,
  damage_dealt: 812.4,
  damage_received: 400,
  vehicles_destroyed: 0,
  vehicles_lost: 0,
  deployables_destroyed: 0,
  squad_lead_seconds: 0,
};

const roster = [
  { player_id: 11, team_id: 2, combat, points: 120, rating_before: 1500, rating_after: 1512.4 },
  {
    player_id: 12,
    team_id: 1,
    combat: null,
    points: null,
    rating_before: null,
    rating_after: null,
  },
];

const feedRow = (id: number, extra: Record<string, unknown> = {}) => ({
  source: 'combat',
  type: 'death',
  event_id: id,
  at: '2026-12-03T10:12:05Z',
  attacker_id: 11,
  victim_id: 12,
  weapon: 'BP_AK74',
  damage: 100,
  teamkill: false,
  target: null,
  ...extra,
});

interface Answers {
  detail?: () => Response;
  feed?: (url: string) => Response;
}

function stub(answers: Answers = {}) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      let response: Response;
      if (url.startsWith(`/api/v1/matches/${MATCH}/players`)) response = json(roster);
      else if (url.startsWith(`/api/v1/matches/${MATCH}/combat`))
        response = (answers.feed ?? (() => json({ items: [feedRow(1)], next_cursor: null })))(url);
      else if (url.startsWith(`/api/v1/matches/${MATCH}`))
        response = (answers.detail ?? (() => json(detail)))();
      else if (url.startsWith('/api/v1/servers'))
        response = json({ items: [{ id: SERVER, name: 'Гарнизон | Narva' }], next_cursor: null });
      else if (url.startsWith('/api/v1/layers'))
        response = json({
          items: [{ code: 'Narva_RAAS_v1', name: 'Нарва RAAS', map: 'Narva', game_mode: 'RAAS' }],
          next_cursor: null,
        });
      else if (url.startsWith('/api/v1/players/'))
        response = json({
          id: Number(url.split('/').at(-1)),
          last_name: `Игрок${url.split('/').at(-1)}`,
        });
      else return Promise.reject(new Error(`unexpected fetch: ${url}`));
      return Promise.resolve(response);
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  clearPlayerNames();
  vi.unstubAllGlobals();
});

describe('MatchCard', () => {
  it('shows the result, teams, roster and combat feed from the real endpoints', async () => {
    const urls = stub();
    render(<MatchCard matchId={MATCH} backHref="/matches?preset=week" />);

    expect(await screen.findByRole('heading', { name: 'Нарва RAAS' })).toBeInTheDocument();
    expect(screen.getByText('1ч 5м')).toBeInTheDocument();
    expect(screen.getByText('Команда 2', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText('0 : 87')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /К списку матчей/ })).toHaveAttribute(
      'href',
      '/matches?preset=week',
    );

    const team2 = within(await screen.findByRole('table', { name: 'Игроки команды 2' }));
    expect(await team2.findByText('Игрок11')).toBeInTheDocument();
    expect(team2.getByText('7/3')).toBeInTheDocument();
    expect(team2.getByText('1512.4 (+12.4)')).toBeInTheDocument();
    const team1 = within(screen.getByRole('table', { name: 'Игроки команды 1' }));
    expect(team1.getAllByText('—').length).toBeGreaterThan(3);

    const feed = within(await screen.findByRole('table', { name: 'Журнал боя' }));
    expect(feed.getByText('+12:05')).toBeInTheDocument();
    expect(feed.getByText('Смерть')).toBeInTheDocument();
    expect(feed.getByText('BP_AK74')).toBeInTheDocument();

    expect(urls).toContain(`/api/v1/matches/${MATCH}/combat?limit=50`);
    expect(urls.some((url) => url.includes('/links') || url.includes('/all-players'))).toBe(false);
    expect(
      within(team2.getByRole('row', { name: /Игрок11/ })).getByRole('link', { name: 'Игрок11' }),
    ).toHaveAttribute('href', '/all-players/11');
  });

  it('pages the feed with the cursor and filters it by the real type key', async () => {
    const urls = stub({
      feed: (url) =>
        url.includes('cursor=c2')
          ? json({ items: [feedRow(2)], next_cursor: null })
          : json({ items: [feedRow(1)], next_cursor: 'c2' }),
    });
    render(<MatchCard matchId={MATCH} backHref="/matches" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Показать ещё' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('table', { name: 'Журнал боя' })).getAllByRole('row'),
      ).toHaveLength(3),
    );
    expect(urls).toContain(`/api/v1/matches/${MATCH}/combat?cursor=c2&limit=50`);

    fireEvent.change(screen.getByLabelText('Тип события'), { target: { value: 'revive' } });
    await waitFor(() =>
      expect(urls).toContain(`/api/v1/matches/${MATCH}/combat?type=revive&limit=50`),
    );
  });

  it('says so when the feed is empty', async () => {
    stub({ feed: () => json({ items: [], next_cursor: null }) });
    render(<MatchCard matchId={MATCH} backHref="/matches" />);
    expect(await screen.findByText('Журнал боя пуст')).toBeInTheDocument();
  });

  it('shows «Матч не найден» for a 404 and an honest error for an outage', async () => {
    stub({
      detail: () => json({ code: 'not_found', message: 'nope', request_id: null }, 404),
    });
    render(<MatchCard matchId={MATCH} backHref="/matches" />);
    expect(await screen.findByText('Матч не найден')).toBeInTheDocument();
    cleanup();

    stub({ detail: () => json({ code: 'internal', message: 'boom', request_id: 'r9' }, 500) });
    render(<MatchCard matchId={MATCH} backHref="/matches" />);
    expect(await screen.findByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.queryByText('Матч не найден')).not.toBeInTheDocument();
  });

  it('shows a feed failure in place of the feed, not as an empty feed', async () => {
    stub({ feed: () => json({ code: 'internal', message: 'boom', request_id: 'r1' }, 500) });
    render(<MatchCard matchId={MATCH} backHref="/matches" />);
    expect(await screen.findAllByRole('button', { name: 'Повторить' })).not.toHaveLength(0);
    expect(screen.queryByText('Журнал боя пуст')).not.toBeInTheDocument();
  });
});
