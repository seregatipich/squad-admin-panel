// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { moscowDayKey, presenceDailyPath } from '@/lib/presence-daily';
import { invalidateReadCache } from '@/lib/read-cache';

import PlayerDetailPage from './page';

const PLAYER_ID = '42';
const STEAM_ID = '76561198000000001';
const EOS_ID = '0002a1b2c3d4e5f60708090a0b0c0d0e';
const YEAR = new Date().getFullYear();
const iso = (month: number, day: number, hour = 12, minute = 0) =>
  new Date(YEAR, month - 1, day, hour, minute).toISOString();

/** `GET /players/42/dossier` (`Dossier`), only the sections the page reads. */
function dossierBody(
  scenario: { online?: boolean; roles?: unknown[] | null; bans?: unknown[] | null } = {},
) {
  return {
    profile: {
      id: 42,
      steam_id: STEAM_ID,
      eos_id: EOS_ID,
      last_name: 'CurrentNick',
      steam_eos_conflict: false,
      first_seen_at: iso(9, 20),
      last_seen_at: iso(10, 20),
      epic_id: null,
      be_guid: null,
      names: [
        {
          name: 'CurrentNick',
          first_seen_at: iso(9, 20),
          last_seen_at: iso(10, 20),
          times_seen: 9,
        },
        { name: 'OldNick', first_seen_at: iso(1, 1), last_seen_at: iso(2, 1), times_seen: 2 },
      ],
      online_servers: scenario.online ? ['srv-1'] : [],
      erased_at: null,
    },
    steam: {
      persona_name: 'SteamNick',
      avatar_url: 'https://avatars.example/a.jpg',
      visibility: 3,
      account_created_at: '2019-11-19T00:00:00.000Z',
      vac_bans: 0,
      game_bans: 0,
      days_since_last_ban: null,
      owns_squad: true,
      squad_minutes: 1240 * 60,
    },
    combat: { matches: 248, kills: 900, deaths: 671, kd: 1.342, teamkills: 3 },
    presence: { play_minutes: 412 * 60 + 1, seed_minutes: 0, boost_minutes: 0, servers: [] },
    live: scenario.online
      ? [
          {
            server_id: 'srv-1',
            match_id: null,
            stale: false,
            last_event_id: 1,
            player: {
              name: 'CurrentNick',
              team_id: 1,
              squad_id: 2,
              kit: 'AFU_Grenadier_02',
              is_squad_leader: false,
            },
          },
        ]
      : [],
    bans: scenario.bans === undefined ? [] : scenario.bans,
    marks: [],
    roles: scenario.roles === undefined ? [] : scenario.roles,
    recent_matches: [],
  };
}

const IPS = [
  {
    ip: '10.0.0.1',
    first_seen_at: iso(1, 1),
    last_seen_at: iso(3, 1),
    country: 'RU',
    region: null,
    city: null,
    timezone: null,
    lat: null,
    lon: null,
  },
  {
    ip: '10.0.0.2',
    first_seen_at: iso(1, 1),
    last_seen_at: iso(10, 1),
    country: 'RU',
    region: null,
    city: 'Moscow',
    timezone: null,
    lat: null,
    lon: null,
  },
];

interface Scenario {
  /** Player online on `srv-1`: `online_servers` and `live` of the dossier. */
  online?: boolean;
  roles?: unknown[] | null;
  /** `dossier.bans` (active bans). */
  bans?: unknown[] | null;
  permissions?: string[];
  squadPermissions?: string[];
  combatView?: boolean;
  actions?: unknown[];
  dossierStatus?: number;
  openSession?: boolean;
  chat?: Array<{ id: number; scope: string; message: string; sentAt: string }>;
  notes?: unknown[];
  /** First and last day of the presence chart; three days by default. */
}

const posts: Array<{ url: string; body: unknown }> = [];
const deletes: Array<{ url: string; body: unknown }> = [];

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

function stubFetch(scenario: Scenario = {}) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const path = url.split('?')[0];
    if (init?.method === 'DELETE') {
      deletes.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      return json({});
    }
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
      if (path === '/api/v1/moderation/bulk') {
        return json({
          succeeded: 1,
          failed: 0,
          items: [
            {
              index: 0,
              ok: true,
              status: 200,
              code: null,
              message: null,
              action_id: 1,
              ban_id: null,
            },
          ],
        });
      }
      return json({}, 200);
    }
    const author = /^\/api\/v1\/players\/(50\d)$/.exec(path ?? '');
    if (author) {
      const names: Record<string, string> = { '501': 'Тестикулы', '502': 'ALFA' };
      return json({ id: Number(author[1]), last_name: names[author[1] ?? ''] ?? null });
    }
    switch (path) {
      case '/api/v1/servers':
        return json({
          items: [{ id: 'srv-1', display_name: '[RU] Deadline', slug: 'rd', log_source: null }],
          total: 1,
        });
      case `/api/v1/players/${PLAYER_ID}/ips`:
        return json(IPS);
      case '/api/v1/me':
        return json({
          player_id: 'me-1',
          permissions: scenario.permissions ?? [],
          squad_permissions: scenario.squadPermissions ?? [],
          combat_view: scenario.combatView ?? false,
        });
      case `/api/v1/players/${PLAYER_ID}/moderation-actions`:
        return json({ items: scenario.actions ?? [], next_cursor: null });
      case `/api/v1/players/${PLAYER_ID}/dossier`:
        return scenario.dossierStatus && scenario.dossierStatus !== 200
          ? json({ error: 'forbidden' }, scenario.dossierStatus)
          : json(
              dossierBody({ online: scenario.online, roles: scenario.roles, bans: scenario.bans }),
            );
      case `/api/v1/players/${PLAYER_ID}/events`:
        return json({
          items: [
            {
              server_id: 'srv-1',
              id: 900,
              event_at: iso(10, 20, 18, 0),
              event_type: 'PLAYER_CONNECTED',
              match_id: null,
              payload: { data: {}, ctx: {} },
            },
          ],
          next_cursor: null,
        });
      case `/api/v1/players/${PLAYER_ID}/coplay`:
        return json([]);
      case `/api/v1/players/${PLAYER_ID}/notes`:
        return json({ items: scenario.notes ?? [], next_cursor: null });
      case `/api/v1/players/${PLAYER_ID}/presence`:
        return json({
          totals: {},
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
        return json([
          {
            day: moscowDayKey(Date.now() - 86_400_000),
            server_id: 'srv-1',
            play_minutes: 60,
            seed_minutes: 0,
            boost_minutes: 0,
          },
          {
            day: moscowDayKey(Date.now() - 86_400_000),
            server_id: 'srv-2',
            play_minutes: 20,
            seed_minutes: 10,
            boost_minutes: 0,
          },
        ]);
      case `/api/v1/players/${PLAYER_ID}/primetime`:
        return json({
          minutes: Array.from({ length: 7 }, () => Array.from({ length: 24 }, (_, h) => h)),
        });
      case `/api/v1/players/${PLAYER_ID}/chat`:
        return json({
          items: (scenario.chat ?? []).map((m) => ({
            at: m.sentAt,
            server_id: 'srv-1',
            event_id: m.id,
            player_id: Number(PLAYER_ID),
            channel: m.scope,
            team_id: null,
            squad_id: null,
            message: m.message,
            is_flagged: false,
            flag_rule_ids: [],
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
  deletes.length = 0;
  invalidateReadCache();
});

function actionView(overrides: Record<string, unknown>) {
  return {
    id: 1,
    kind: 'ban',
    server_id: null,
    target_player_id: 42,
    ban_id: null,
    rule_code: null,
    text: null,
    via_api_key: false,
    created_by_player_id: null,
    created_by_service_account_id: null,
    result: 'ok',
    reverted_at: null,
    reverted_by_player_id: null,
    reverted_by_service_account_id: null,
    revert_reason: null,
    created_at: iso(10, 19, 15, 34),
    ...overrides,
  };
}

const ACTIVE_BAN = actionView({
  id: 11,
  kind: 'ban',
  ban_id: 77,
  text: 'Тимкилл',
  created_by_player_id: 501,
});
/** `dossier.bans` entry of {@link ACTIVE_BAN}. */
const DOSSIER_BAN = {
  id: 77,
  server_id: null,
  reason: 'Тимкилл',
  expires_at: iso(12, 22),
  created_at: iso(10, 19, 15, 34),
};
const UNBAN = actionView({
  id: 12,
  kind: 'unban',
  text: 'руин админки',
  created_by_player_id: 502,
  created_at: iso(10, 19, 15, 36),
});

describe('player profile page', () => {
  it('has no evidence section and asks for no media', async () => {
    const fetchMock = stubFetch();
    await renderPage();
    await screen.findByRole('heading', { level: 1, name: /CurrentNick/ });
    expect(screen.queryByRole('heading', { level: 2, name: 'Доказательства' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Доказательства/ })).toBeNull();
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls.some((url) => url.includes('/media'))).toBe(false);
  });

  it('asks presence/daily for 30 Moscow days via from and labels each axis day once', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = stubFetch();
    await renderPage();
    expect(await screen.findByText('1ч 30м')).toBeTruthy();
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toContain(presenceDailyPath(PLAYER_ID, 30, Date.now()));
    const keyWarnings = consoleError.mock.calls.filter((call) =>
      String(call[0]).includes('same key'),
    );
    consoleError.mockRestore();
    expect(keyWarnings).toEqual([]);
  });

  it.each(['not-an-id', '76561198000000001', '0'])(
    'refuses the route id %s without calling the API',
    async (id) => {
      const fetchMock = stubFetch();
      await renderPage(id);
      expect(screen.getByText('Некорректный идентификатор игрока')).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('shows the name, a Steam link in «Идентификаторы» and the header stats from the player and the dossier', async () => {
    stubFetch();
    await renderPage();
    // Ник в h1 — текст (макет, review-pkg4 RB1); путь в Steam — ссылка в «Идентификаторах».
    expect(screen.getByRole('heading', { level: 1, name: /CurrentNick/ })).toBeTruthy();
    const link = screen.getByRole('link', { name: /Открыть в Steam/ });
    expect(link.getAttribute('href')).toBe(`https://steamcommunity.com/profiles/${STEAM_ID}`);
    const header = screen.getByRole('banner');
    await waitFor(() => expect(within(header).getByText('248')).toBeTruthy());
    expect(within(header).getByText('20.09')).toBeTruthy();
    expect(within(header).getByText('412 ч')).toBeTruthy();
    expect(within(header).getByText('1.34')).toBeTruthy();
  });

  it('puts «←», the avatar and the name first and the moderation buttons last in the header (§1.4)', async () => {
    stubFetch();
    await renderPage();
    const header = screen.getByRole('banner');
    const link = within(header).getByRole('heading', { level: 1, name: /CurrentNick/ });
    const kick = within(header).getByRole('button', { name: 'Ещё действия' });
    const avatar = within(header).getByTestId('player-avatar');
    // §1.2: «←» к списку на вложенной странице, как у матча, клана и архива.
    const back = within(header).getByRole('link', { name: 'К списку игроков' });
    expect(back).toHaveAttribute('href', '/players');
    expect(back.compareDocumentPosition(avatar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(avatar.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(kick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('offers a retry when the dossier cannot be read', async () => {
    stubFetch({ dossierStatus: 403 });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <PlayerDetailPage params={Promise.resolve({ id: PLAYER_ID })} />
        </Suspense>,
      );
    });
    expect(await screen.findByText('Не удалось загрузить карточку игрока')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeTruthy();
  });

  it('lists moderator decisions with a red pill only for the ban still in force, and the ban line', async () => {
    stubFetch({
      actions: [UNBAN, ACTIVE_BAN],
      bans: [DOSSIER_BAN],
      permissions: ['mod:ban_temp', 'mod:unban'],
    });
    await renderPage();
    const list = await screen.findByRole('list', { name: 'События игрока' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText('Разбан')).toBeTruthy();
    expect(
      await within(rows[0] as HTMLElement).findByRole('link', { name: 'ALFA' }),
    ).toHaveAttribute('href', '/players/502');
    expect(within(rows[0] as HTMLElement).getByText(/причина: руин админки/)).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText('Бан')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText(/Тимкилл · все серверы/)).toBeTruthy();
    expect(screen.getByText('Забанен до 22.12 · Тимкилл')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Разбанить' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Забанить' })).toBeNull();
  });

  it('lifts the active ban with DELETE /bans/{id} and the typed reason', async () => {
    stubFetch({ actions: [ACTIVE_BAN], bans: [DOSSIER_BAN], permissions: ['mod:unban'] });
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
      expect(deletes).toContainEqual({ url: '/api/v1/bans/77', body: { reason: 'ошибка' } }),
    );
  });

  it('keeps the ban popover open with the offline note when the player is not on a server', async () => {
    stubFetch({ permissions: ['mod:ban_temp'] });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Забанить' }));
    const dialog = screen.getByRole('dialog', { name: 'Забанить CurrentNick' });
    fireEvent.change(within(dialog).getByLabelText('Причина'), { target: { value: 'читы' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Забанить' }));
    });
    expect(
      await within(dialog).findByText('Игрок сейчас оффлайн — действие через RCON недоступно.'),
    ).toBeTruthy();
    expect(posts.some((post) => post.url === '/api/v1/moderation/bulk')).toBe(false);
  });

  it('bans from the popover: a reason is required and the term goes to the API', async () => {
    stubFetch({ permissions: ['mod:ban_temp', 'mod:ban_perm'], online: true });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Забанить' }));
    const dialog = screen.getByRole('dialog', { name: 'Забанить CurrentNick' });
    expect(
      within(dialog)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['1 день', '7 дней', '30 дней', 'Навсегда']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Забанить' }));
    expect(within(dialog).getByText('Укажите причину')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Срок'), { target: { value: '7d' } });
    fireEvent.change(within(dialog).getByLabelText('Причина'), { target: { value: 'читы' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Забанить' }));
    });
    await waitFor(() =>
      expect(posts).toContainEqual({
        url: '/api/v1/moderation/bulk',
        body: {
          confirm_bulk: true,
          action: 'ban',
          text: 'читы',
          duration_minutes: 7 * 24 * 60,
          items: [{ server_id: 'srv-1', player: PLAYER_ID }],
        },
      }),
    );
    expect(await screen.findByText('Игрок забанен')).toBeTruthy();
  });

  it('offers only the ban terms the viewer may give', async () => {
    stubFetch({ permissions: ['mod:ban_temp'] });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Забанить' }));
    const options = within(screen.getByRole('dialog')).getAllByRole('option');
    expect(options.map((o) => o.textContent)).not.toContain('Навсегда');
  });

  it('kicks from the popover with a default reason', async () => {
    stubFetch({ permissions: ['mod:kick'], online: true });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Кикнуть' }));
    const dialog = screen.getByRole('dialog', { name: 'Кикнуть CurrentNick?' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Кикнуть' }));
    });
    await waitFor(() =>
      expect(posts).toContainEqual(
        expect.objectContaining({
          url: '/api/v1/moderation/bulk',
          body: expect.objectContaining({ action: 'kick', text: 'Кик администратором' }),
        }),
      ),
    );
  });

  it('bans the nick from the popover as an exact kick rule', async () => {
    stubFetch({ squadPermissions: ['ban'], permissions: ['mod:ban_perm'] });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Ещё действия' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Забанить ник…' }));
    const dialog = screen.getByRole('dialog', { name: 'Забанить ник «CurrentNick»?' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Забанить ник' }));
    });
    expect(posts).toContainEqual({
      url: '/api/v1/banned-names',
      body: {
        mode: 'exact',
        pattern: 'CurrentNick',
        action: 'kick',
        kick_message: null,
        enabled: true,
      },
    });
    expect(await screen.findByText('Ник забанен')).toBeTruthy();
  });

  it.each([
    { squadPermissions: ['ban'], permissions: ['mod:ban_temp'] },
    { squadPermissions: [], permissions: ['mod:ban_perm'] },
  ])('hides «Забанить ник» without both Squad ban and mod:ban_perm', async (scenario) => {
    stubFetch(scenario);
    await renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Ещё действия' }));
    expect(screen.queryByRole('menuitem', { name: 'Забанить ник…' })).toBeNull();
  });

  it('reads the player events with player-scoped types instead of the old «Админ» filter', async () => {
    const fetchMock = stubFetch({ permissions: ['events:view'] });
    await renderPage();
    const filters = screen.getByRole('tablist', { name: 'Активность: тип событий' });
    expect(within(filters).queryByRole('tab', { name: /Админ/ })).toBeNull();
    await act(async () => {
      fireEvent.click(within(filters).getByRole('tab', { name: 'Входы' }));
    });
    const list = await screen.findByRole('list', { name: 'События игрока' });
    expect(within(list).getByText('Вход')).toBeTruthy();
    expect(within(list).getByText(/\[RU\] Deadline/)).toBeTruthy();
    const url = fetchMock.mock.calls
      .map(([input]) => String(input))
      .find((u) => u.startsWith(`/api/v1/players/${PLAYER_ID}/events?`));
    const params = new URL(url ?? '', 'http://x').searchParams;
    expect(params.get('types')).toBe('PLAYER_CONNECTED,PLAYER_DISCONNECTED');
    expect(params.get('from')).toBeTruthy();
    expect(params.get('playerId')).toBeNull();
  });

  it('lists the active role assignments of the dossier', async () => {
    stubFetch({
      roles: [
        { assignment_id: 1, role: 'VIP', server_id: null },
        { assignment_id: 2, role: 'Модератор', server_id: 'srv-1' },
      ],
    });
    await renderPage();
    const list = await screen.findByRole('list', { name: 'Действующие роли' });
    expect(within(list).getByText('VIP')).toBeTruthy();
    expect(within(list).queryByText(/сервер/)).toBeNull();
  });

  it('says so when the viewer may not read roles', async () => {
    stubFetch({ roles: null });
    await renderPage();
    expect(await screen.findByText('Нет права смотреть роли')).toBeTruthy();
  });

  it('shows the chat only with events:view and filters it by the search text', async () => {
    const chat = [
      { id: 1, scope: 'all', message: '!cmd 1 отряд танк', sentAt: iso(10, 18, 12, 47) },
      { id: 2, scope: 'all', message: '+', sentAt: iso(10, 3) },
    ];
    stubFetch({ chat });
    await renderPage();
    expect(screen.queryByRole('tab', { name: /Чат/ })).toBeNull();
    expect(screen.queryByText('!cmd')).toBeNull();
    cleanup();
    const fetchMock = stubFetch({ permissions: ['events:view'], chat });
    await renderPage();
    const list = await screen.findByRole('list', { name: 'События игрока' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(within(list).getByText('!cmd')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Поиск по сообщениям'), { target: { value: 'танк' } });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list.querySelector('mark')?.textContent).toBe('танк');
    const chatUrl = fetchMock.mock.calls
      .map(([input]) => String(input))
      .find((url) => url.includes('/chat?'));
    expect(chatUrl).toMatch(
      new RegExp(`^/api/v1/players/${PLAYER_ID}/chat\\?from=[^&]+&limit=10$`),
    );
  });

  it('lists notes and adds a new one', async () => {
    stubFetch({
      notes: [
        {
          id: 1,
          player_id: Number(PLAYER_ID),
          body: 'Предупреждён устно',
          created_by_player_id: 501,
          created_by_service_account_id: null,
          created_at: iso(10, 20, 8, 5),
          updated_at: iso(10, 20, 8, 5),
        },
        {
          id: 2,
          player_id: Number(PLAYER_ID),
          body: 'Из бота',
          created_by_player_id: null,
          created_by_service_account_id: 'svc-1',
          created_at: iso(10, 20, 8, 6),
          updated_at: iso(10, 20, 8, 6),
        },
      ],
    });
    await renderPage();
    expect(await screen.findByText('Предупреждён устно')).toBeTruthy();
    const notes = screen.getByRole('list', { name: 'События игрока' });
    expect(await within(notes).findByRole('link', { name: 'Тестикулы' })).toHaveAttribute(
      'href',
      '/players/501',
    );
    expect(within(notes).getByText('Сервис')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Новая заметка'), { target: { value: 'новая' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    });
    expect(posts).toContainEqual({
      url: `/api/v1/players/${PLAYER_ID}/notes`,
      body: { body: 'новая' },
    });
  });

  it('merges decisions, notes and chat into one newest-first feed with per-kind filters and counts', async () => {
    stubFetch({
      permissions: ['events:view'],
      actions: [ACTIVE_BAN, UNBAN],
      bans: [DOSSIER_BAN],
      notes: [
        {
          id: 1,
          player_id: Number(PLAYER_ID),
          body: 'Предупреждён устно',
          created_by_player_id: 501,
          created_by_service_account_id: null,
          created_at: iso(10, 20, 8, 5),
          updated_at: iso(10, 20, 8, 5),
        },
      ],
      chat: [{ id: 1, scope: 'team', message: 'привет всем', sentAt: iso(10, 18, 12, 47) }],
    });
    await renderPage();
    const list = await screen.findByRole('list', { name: 'События игрока' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(4));
    const order = within(list)
      .getAllByRole('listitem')
      .map((row) => row.textContent ?? '');
    expect(order[0]).toContain('Предупреждён устно');
    expect(order[1]).toContain('Разбан');
    expect(order[2]).toContain('Бан');
    expect(order[3]).toContain('привет всем');
    expect(order[3]).toContain('Команда');

    const filters = screen.getByRole('tablist', { name: 'Активность: тип событий' });
    expect(within(filters).getByRole('tab', { name: /^Все\s*4$/ })).toBeTruthy();
    expect(within(filters).getByRole('tab', { name: /^Наказания\s*2$/ })).toBeTruthy();
    expect(within(filters).getByRole('tab', { name: /^Чат\s*1$/ })).toBeTruthy();
    expect(within(filters).getByRole('tab', { name: /^Заметки\s*1$/ })).toBeTruthy();

    fireEvent.click(within(filters).getByRole('tab', { name: /^Наказания/ }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText('Предупреждён устно')).toBeNull();
    fireEvent.click(within(filters).getByRole('tab', { name: /^Заметки/ }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Предупреждён устно')).toBeTruthy();
    expect(screen.queryByLabelText('Количество сообщений')).toBeNull();
    fireEvent.click(within(filters).getByRole('tab', { name: /^Чат/ }));
    expect(screen.getByLabelText('Количество сообщений')).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('привет всем')).toBeTruthy();
  });

  it('says so for an empty filter and marks a ban that no longer binds', async () => {
    stubFetch({ actions: [ACTIVE_BAN], bans: [] });
    await renderPage();
    const list = await screen.findByRole('list', { name: 'События игрока' });
    expect(within(list).getByText('(не действует)')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /^Заметки/ }));
    expect(screen.getByText('Событий нет')).toBeTruthy();
  });

  it('shows the identification block with copy chips, VAC state, names and IPs', async () => {
    stubFetch({ permissions: ['player:view_ips'] });
    const writeText = stubClipboard();
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Копировать SteamID64' }));
    });
    expect(writeText).toHaveBeenCalledWith(STEAM_ID);
    expect(screen.getByRole('button', { name: 'Копировать EOS ID' })).toBeTruthy();
    expect(await screen.findByText('создан 19.11.2019')).toBeTruthy();
    expect(screen.getByText('Без VAC-банов')).toBeTruthy();
    expect(screen.getByText('1 240 ч')).toBeTruthy();
    expect(screen.getByText('OldNick')).toBeTruthy();
    const ipRows = await screen.findAllByText(/^10\.0\.0\./);
    const rows = ipRows.map((cell) => cell.closest('li'));
    expect(rows[0]?.textContent).toContain('10.0.0.2');
    expect(rows[0]?.textContent).toContain('последний');
    expect(rows[1]?.textContent).toContain('10.0.0.1');
    expect(rows[0]?.querySelector('.fi-ru')).toBeTruthy();
  });

  it('hides the IPs without players:view_ip and does not ask for them', async () => {
    const fetchMock = stubFetch();
    await renderPage();
    expect(screen.queryByText('IP адреса')).toBeNull();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/ips'))).toBe(false);
  });

  it('shows «Сейчас в игре» only during an open session and copies the teleport command', async () => {
    stubFetch();
    await renderPage();
    expect(screen.queryByText('Сейчас в игре')).toBeNull();
    cleanup();
    stubFetch({ online: true });
    const writeText = stubClipboard();
    await renderPage();
    expect(await screen.findByText('[RU] Deadline')).toBeTruthy();
    expect(screen.getByText('Squad 2')).toBeTruthy();
    expect(screen.getByText('AFU_Grenadier_02')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Копировать телепорт' }));
    });
    expect(writeText).toHaveBeenCalledWith(`AdminTeleportToPlayer ${STEAM_ID}`);
  });

  it('draws the online card with the total played and the primetime window', async () => {
    stubFetch();
    await renderPage();
    expect(await screen.findByText('1ч 30м')).toBeTruthy();
    expect(screen.getByText('за 90 дней')).toBeTruthy();
    expect(screen.getByText('UTC+03:00')).toBeTruthy();
  });
});
