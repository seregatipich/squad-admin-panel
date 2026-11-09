import { act, render } from '@testing-library/react';
import { vi } from 'vitest';
import { json } from '@/test-support';
import { PlayerActionCard } from './PlayerActionCard';
import type { RosterPlayer } from './roster-format';

export const PLAYER_ID = '019e2000-0000-7000-8000-0000000000aa';
const SERVER_ID = 'srv-1';
const PERMISSIONS = ['player:view', 'events:view', 'player:set_flags', 'mod:unban', 'mod:ban_perm'];

export const PLAYER: RosterPlayer = {
  player_id: PLAYER_ID,
  rcon_id: 1,
  eos_id: 'eos-leader',
  steam_id64: '76561198000000001',
  name: 'Leader',
  team_id: 1,
  squad_id: 2,
  is_leader: false,
  role: null,
  first_seen_at: null,
};

export const PROFILE = {
  steam_id64: '76561198000000099',
  canonical_name: 'Leader',
  first_seen_at: '2026-01-02T03:04:05.000Z',
  last_seen_at: '2026-02-03T04:05:06.000Z',
  total_time_played_seconds: 7500,
  avatar_url: 'https://example.test/a.png',
  persona_name: null,
  vac_banned: true,
  vac_ban_count: 2,
  game_ban_count: 0,
  steam_playtime_minutes: 600,
};

export const ACTIVE_BAN = {
  id: 'ban-1',
  action_type: 'ban',
  reason: 'читы',
  created_at: '2026-07-01T10:00:00.000Z',
  reverted_at: null,
  server: { id: SERVER_ID, name: 'Тестовый сервер' },
  author: { kind: 'system', label: 'test' },
};

export type Route = (url: string, init?: RequestInit) => Response | undefined;

const DEFAULT_BODIES: Array<[string, unknown]> = [
  ['/presence/daily', { series: [] }],
  ['active_bans=true', { actions: [] }],
  ['/moderation-actions', { actions: [] }],
  ['/marks', { items: [] }],
  ['/mark-types', []],
];

function answer(url: string, routes: Array<[string, Route]>, init?: RequestInit): Response {
  for (const [part, route] of routes) {
    const response = url.includes(part) ? route(url, init) : undefined;
    if (response) return response;
  }
  const fallback = DEFAULT_BODIES.find(([part]) => url.includes(part));
  return json(fallback ? fallback[1] : {});
}

export function stubApi(routes: Array<[string, Route]> = []) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(answer(String(input), routes, init)),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export const urlsOf = (fetchMock: ReturnType<typeof stubApi>) =>
  fetchMock.mock.calls.map(([input]) => String(input));

export const playerRoute = (path: string, body: unknown): [string, Route] => [
  path,
  (url) => (url.endsWith(path) ? json(body) : undefined),
];

export const profileRoute = (body: unknown = { player: PROFILE }) =>
  playerRoute(`/api/v1/players/${PLAYER_ID}`, body);

interface CardOverrides {
  player?: RosterPlayer;
  permissions?: string[];
  abilities?: { warn: boolean; kick: boolean; ban: boolean };
  canChat?: boolean;
  onQuickAction?: () => void;
  onMessage?: () => void;
}

export async function renderCard(overrides: CardOverrides = {}) {
  render(
    <PlayerActionCard
      player={overrides.player ?? PLAYER}
      serverId={SERVER_ID}
      canChat={overrides.canChat ?? false}
      abilities={overrides.abilities ?? { warn: true, kick: true, ban: true }}
      panelPermissions={overrides.permissions ?? PERMISSIONS}
      onClose={() => {}}
      onQuickAction={overrides.onQuickAction ?? (() => {})}
      onMessage={overrides.onMessage ?? (() => {})}
    />,
  );
  await act(async () => {});
}
