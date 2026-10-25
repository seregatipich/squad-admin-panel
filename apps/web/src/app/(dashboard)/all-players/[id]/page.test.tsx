// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateReadCache } from '@/lib/read-cache';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/all-players/b1e2c3d4-0000-0000-0000-000000000001'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import PlayerDetailPage from './page';

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';
const STEAM_ID = '76561198000000001';
const EOS_ID = '0002a1b2c3d4e5f60708090a0b0c0d0e';
const YEAR = new Date().getFullYear();
const iso = (month: number, day: number, hour = 12, minute = 0) =>
  new Date(YEAR, month - 1, day, hour, minute).toISOString();

function playerBody(overrides: Record<string, unknown> = {}) {
  return {
    player: {
      id: PLAYER_ID,
      steam_id64: STEAM_ID,
      canonical_name: 'CurrentNick',
      eos_id: EOS_ID,
      first_seen_at: iso(9, 20),
      last_seen_at: iso(10, 20),
      total_time_played_seconds: 412 * 3600 + 59,
      steam_account_created_at: '2019-11-19T00:00:00.000Z',
      vac_banned: false,
      vac_ban_count: 0,
      steam_playtime_minutes: 1240 * 60,
      steam_checked_at: iso(10, 1),
      ...overrides,
    },
    clan: null,
    names: [
      {
        name: 'OldNick',
        name_normalized: 'oldnick',
        first_seen_at: iso(1, 1),
        last_seen_at: iso(2, 1),
        observation_count: 2,
      },
    ],
    ips: [
      {
        ip: '10.0.0.1',
        country_code: 'RU',
        country_name: 'Russia',
        region: null,
        city: null,
        timezone_offset: null,
        latitude: null,
        longitude: null,
        first_seen_at: iso(1, 1),
        last_seen_at: iso(3, 1),
        observation_count: 1,
      },
      {
        ip: '10.0.0.2',
        country_code: 'RU',
        country_name: 'Russia',
        region: null,
        city: null,
        timezone_offset: null,
        latitude: null,
        longitude: null,
        first_seen_at: iso(1, 1),
        last_seen_at: iso(10, 1),
        observation_count: 1,
      },
    ],
    locations: [],
    ips_visible: true,
    geo_configured: true,
  };
}

interface Scenario {
  player?: ReturnType<typeof playerBody>;
  permissions?: string[];
  squadPermissions?: string[];
  combatView?: boolean;
  actions?: unknown[];
  role?: unknown;
  dossierStatus?: number;
  openSession?: boolean;
  chat?: Array<{ id: number; scope: string; message: string; sentAt: string }>;
  notes?: unknown[];
}

const posts: Array<{ url: string; body: unknown }> = [];

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

function stubFetch(scenario: Scenario = {}) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const path = url.split('?')[0];
    if (init?.method === 'POST') {
      posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      if (path === `/api/v1/players/${PLAYER_ID}/notes`) {
        return json(
          {
            id: 'note-new',
            player_id: PLAYER_ID,
            author: { id: 'me', name: 'Me', role_color: null },
            body: 'x',
            created_at: iso(10, 21),
            updated_at: null,
            edited: false,
          },
          201,
        );
      }
      return json({}, 200);
    }
    switch (path) {
      case `/api/v1/players/${PLAYER_ID}`:
        return json(scenario.player ?? playerBody());
      case '/api/v1/me':
        return json({
          player_id: 'me-1',
          permissions: scenario.permissions ?? [],
          squad_permissions: scenario.squadPermissions ?? [],
          combat_view: scenario.combatView ?? false,
        });
      case `/api/v1/players/${PLAYER_ID}/moderation-actions`:
        return json({ actions: scenario.actions ?? [] });
      case `/api/v1/players/${PLAYER_ID}/dossier`:
        return scenario.dossierStatus && scenario.dossierStatus !== 200
          ? json({ error: 'forbidden' }, scenario.dossierStatus)
          : json({ skill: { matches: 248, kd: 1.342, winrate: 0.52 } });
      case `/api/v1/players/${PLAYER_ID}/role`:
        return json({ role: scenario.role ?? null });
      case `/api/v1/players/${PLAYER_ID}/coplay`:
        return json({ partners: [] });
      case `/api/v1/players/${PLAYER_ID}/notes`:
        return json({
          items: scenario.notes ?? [],
          next_cursor: null,
          total: (scenario.notes ?? []).length,
        });
      case `/api/v1/players/${PLAYER_ID}/presence`:
        return json({
          totals: {},
          bonus: { formula: '', value_seconds: 0 },
          by_server: [],
          sessions: scenario.openSession
            ? [
                {
                  id: 's1',
                  server_id: 'srv-1',
                  server_name: '[RU] Deadline',
                  server_slug: 'rd',
                  mode: 'online',
                  connected_at: new Date(Date.now() - (60 + 54) * 60_000).toISOString(),
                  disconnected_at: null,
                  online_seconds: 0,
                  boost_seconds: 0,
                  queue_seconds: 0,
                  seed_seconds: 0,
                },
              ]
            : [],
          week: { from: '', to: '' },
        });
      case `/api/v1/players/${PLAYER_ID}/presence/daily`:
        return json({
          range: 30,
          from: `${YEAR}-10-01`,
          to: `${YEAR}-10-03`,
          series: [
            {
              day: `${YEAR}-10-02`,
              online_seconds: 5400,
              boost_seconds: 0,
              queue_seconds: 0,
              seed_seconds: 0,
            },
          ],
        });
      case `/api/v1/players/${PLAYER_ID}/primetime`:
        return json({
          window: { from: '', to: '', days: 90 },
          timezone: null,
          offset_minutes: 180,
          histogram: Array.from({ length: 24 }, (_, h) => h),
          primetime: { label: '18:00–22:00', start_hour: 18, end_hour: 22 },
        });
      case '/api/v1/chat/messages':
        return json({
          items: (scenario.chat ?? []).map((m) => ({
            ...m,
            serverId: 'srv-1',
            source: 'log',
            isFlagged: false,
            teamId: null,
            squadId: null,
            player: { id: PLAYER_ID, nickname: 'CurrentNick' },
          })),
          next_cursor: null,
        });
      default:
        return json({ error: 'not_found' }, 404);
    }
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function stubClipboard() {
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return writeText;
}

async function renderPage(id = PLAYER_ID) {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <PlayerDetailPage params={Promise.resolve({ id })} />
      </Suspense>,
    );
  });
  if (id === PLAYER_ID) await screen.findByRole('heading', { level: 1 });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  posts.length = 0;
  invalidateReadCache();
});

const ACTIVE_BAN = {
  id: 'act-ban',
  action_type: 'ban',
  reason: 'Тимкилл',
  context: { expires_at: iso(12, 22) },
  created_at: iso(10, 19, 15, 34),
  reverted_at: null,
  in_force: true,
  author: { kind: 'player', id: 'a1', name: 'Тестикулы' },
};
const UNBAN = {
  id: 'act-unban',
  action_type: 'unban',
  reason: 'руин админки',
  context: {},
  created_at: iso(10, 19, 15, 36),
  reverted_at: null,
  in_force: null,
  author: { kind: 'player', id: 'a2', name: 'ALFA' },
};

describe('player profile page', () => {
  it('refuses a route id that is not a UUID without calling the API', async () => {
    const fetchMock = stubFetch();
    await renderPage('not-a-uuid');
    expect(screen.getByText('Некорректный идентификатор игрока')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the name as a Steam link and the header stats from the player and the dossier', async () => {
    stubFetch();
    await renderPage();
    const link = screen.getByRole('link', { name: /CurrentNick/ });
    expect(link.getAttribute('href')).toBe(`https://steamcommunity.com/profiles/${STEAM_ID}`);
    const header = screen.getByRole('banner');
    await waitFor(() => expect(within(header).getByText('248')).toBeTruthy());
    expect(within(header).getByText('20.09')).toBeTruthy();
    expect(within(header).getByText('412 ч')).toBeTruthy();
    expect(within(header).getByText('1.34')).toBeTruthy();
    expect(within(header).getByText('52%')).toBeTruthy();
  });

  it('renders dashes for match stats the viewer may not see', async () => {
    stubFetch({ dossierStatus: 403 });
    await renderPage();
    const header = screen.getByRole('banner');
    await waitFor(() => expect(within(header).getAllByText('—')).toHaveLength(3));
  });

  it('lists moderator decisions with a red pill only for the ban still in force, and the ban line', async () => {
    stubFetch({ actions: [UNBAN, ACTIVE_BAN], permissions: ['mod:ban_temp', 'mod:unban'] });
    await renderPage();
    const list = await screen.findByRole('list', { name: 'События игрока' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText('Разбан')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText('ALFA')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText(/до 22\.12 · Тимкилл/)).toBeTruthy();
    expect(screen.getByText('Забанен до 22.12 · Тимкилл')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Разбанить' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Забанить' })).toBeNull();
  });

  it('reverts the active ban with the typed reason', async () => {
    stubFetch({ actions: [ACTIVE_BAN], permissions: ['mod:unban'] });
    await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Разбанить' }));
    expect(within(dialog).getByText('Укажите причину')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Причина'), { target: { value: 'ошибка' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Разбанить' }));
    });
    await waitFor(() =>
      expect(posts).toContainEqual({
        url: '/api/v1/moderation-actions/act-ban/revert',
        body: { reason: 'ошибка' },
      }),
    );
  });

  it('tells the moderator the player is offline instead of opening a ban over RCON', async () => {
    stubFetch({ permissions: ['mod:ban_temp'] });
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Забанить' }));
    });
    expect(
      await screen.findByText('Игрок сейчас оффлайн — действие через RCON недоступно.'),
    ).toBeTruthy();
  });

  it('offers the «Админ» activity filter only for a member of the administration', async () => {
    stubFetch();
    await renderPage();
    const select = screen.getByLabelText('Активность: тип событий');
    expect(within(select).queryByRole('option', { name: 'Админ' })).toBeNull();
    cleanup();
    invalidateReadCache();
    stubFetch({
      role: {
        id: 'r',
        name: 'Администратор',
        color: 'sky',
        is_system_role: false,
        role_expires_at: null,
        role_comment: null,
      },
    });
    await renderPage();
    const staffSelect = screen.getByLabelText('Активность: тип событий');
    await waitFor(() =>
      expect(within(staffSelect).getByRole('option', { name: 'Админ' })).toBeTruthy(),
    );
    fireEvent.change(staffSelect, { target: { value: 'admin' } });
    expect(screen.getByLabelText('Действия админа: тип')).toBeTruthy();
  });

  it('shows the chat only with events:view and filters it by the search text', async () => {
    stubFetch({
      chat: [
        { id: 1, scope: 'all', message: '!cmd 1 отряд танк', sentAt: iso(10, 18, 12, 47) },
        { id: 2, scope: 'all', message: '+', sentAt: iso(10, 3) },
      ],
    });
    await renderPage();
    expect(screen.queryByRole('table', { name: 'История чата игрока' })).toBeNull();
    cleanup();
    stubFetch({
      permissions: ['events:view'],
      chat: [
        { id: 1, scope: 'all', message: '!cmd 1 отряд танк', sentAt: iso(10, 18, 12, 47) },
        { id: 2, scope: 'all', message: '+', sentAt: iso(10, 3) },
      ],
    });
    await renderPage();
    const table = await screen.findByRole('table', { name: 'История чата игрока' });
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3));
    expect(within(table).getByText('!cmd')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Поиск по сообщениям'), { target: { value: 'танк' } });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(table.querySelector('mark')?.textContent).toBe('танк');
  });

  it('lists notes and adds a new one', async () => {
    stubFetch({
      notes: [
        {
          id: 'n1',
          player_id: PLAYER_ID,
          author: { id: 'a', name: 'Kot_31', role_color: null },
          body: 'Предупреждён устно',
          created_at: iso(10, 20, 8, 5),
          updated_at: null,
          edited: false,
        },
      ],
    });
    await renderPage();
    expect(await screen.findByText('Предупреждён устно')).toBeTruthy();
    expect(screen.getByText('Kot_31')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Новая заметка'), { target: { value: 'новая' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    });
    expect(posts).toContainEqual({
      url: `/api/v1/players/${PLAYER_ID}/notes`,
      body: { body: 'новая' },
    });
  });

  it('shows the identification block with copy chips, VAC state, names and IPs', async () => {
    stubFetch();
    const writeText = stubClipboard();
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Копировать SteamID64' }));
    });
    expect(writeText).toHaveBeenCalledWith(STEAM_ID);
    expect(screen.getByRole('button', { name: 'Копировать EOS ID' })).toBeTruthy();
    expect(screen.getByText('создан 19.11.2019')).toBeTruthy();
    expect(screen.getByText('Без VAC-банов')).toBeTruthy();
    expect(screen.getByText('1 240 ч')).toBeTruthy();
    expect(screen.getByText('OldNick')).toBeTruthy();
    const ips = screen
      .getAllByRole('listitem')
      .filter((item) => item.textContent?.includes('10.0.0.'));
    expect(ips[0]?.textContent).toContain('10.0.0.2');
    expect(ips[0]?.textContent).toContain('последний');
  });

  it('hides the IPs when the viewer may not see them', async () => {
    stubFetch({ player: { ...playerBody(), ips_visible: false } });
    await renderPage();
    expect(screen.queryByText('IP адреса')).toBeNull();
  });

  it('shows «Сейчас в игре» only during an open session and copies the teleport command', async () => {
    stubFetch();
    await renderPage();
    expect(screen.queryByText('Сейчас в игре')).toBeNull();
    cleanup();
    stubFetch({ openSession: true });
    const writeText = stubClipboard();
    await renderPage();
    expect(await screen.findByText('[RU] Deadline')).toBeTruthy();
    expect(screen.getByText('1ч 54м')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Копировать телепорт' }));
    });
    expect(writeText).toHaveBeenCalledWith(`AdminTeleportToPlayer ${STEAM_ID}`);
  });

  it('draws the online card with the total played and the primetime range', async () => {
    stubFetch();
    await renderPage();
    expect(await screen.findByText('1ч 30м')).toBeTruthy();
    expect(screen.getByText('18:00–22:00')).toBeTruthy();
    expect(screen.getByText('за 90 дней')).toBeTruthy();
    expect(screen.getByText('UTC+03:00')).toBeTruthy();
  });
});
