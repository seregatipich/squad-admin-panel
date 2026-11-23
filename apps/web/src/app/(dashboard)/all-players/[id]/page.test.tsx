// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateReadCache } from '@/lib/read-cache';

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
        other_accounts: 2,
        other_player_id: 'b1e2c3d4-0000-0000-0000-000000000009',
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
  /** First and last day of the presence chart; three days by default. */
  dailyRange?: [string, string];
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
      if (path === '/api/v1/moderation-actions/bulk') {
        return json({
          applied: 1,
          failed: 0,
          results: [{ player_id: PLAYER_ID, status: 'applied' }],
        });
      }
      return json({}, 200);
    }
    switch (path) {
      case `/api/v1/players/${PLAYER_ID}/moderation-summary`:
        return json({ kick: { total: 3, last_30d: 1 } });
      case '/api/v1/servers/srv-1/roster':
        return json({
          polled_at: null,
          players: [
            {
              player_id: PLAYER_ID,
              rcon_id: 1,
              eos_id: EOS_ID,
              steam_id64: STEAM_ID,
              name: 'CurrentNick',
              team_id: 1,
              squad_id: 2,
              is_leader: false,
              role: 'AFU_Grenadier_02',
              first_seen_at: null,
            },
          ],
          squads: [
            {
              team_id: 1,
              squad_id: 2,
              name: 'Tanks',
              size: 4,
              locked: false,
              is_command_squad: false,
              creator_eos_id: null,
            },
          ],
        });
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
          from: scenario.dailyRange?.[0] ?? `${YEAR}-10-01`,
          to: scenario.dailyRange?.[1] ?? `${YEAR}-10-03`,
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
      case `/api/v1/players/${PLAYER_ID}/media`:
        return json({ items: [] });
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
  it('shows the evidence card with the upload-link button', async () => {
    stubFetch();
    await renderPage();
    expect(await screen.findByRole('heading', { level: 2, name: 'Доказательства' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Получить ссылку для загрузки' })).toBeTruthy();
  });

  // Three days for five axis slots used to place the same day under several slots.
  it('labels each day of a short presence series once', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFetch();
    await renderPage();
    expect(await screen.findAllByText('01.10')).toHaveLength(1);
    expect(screen.getAllByText('02.10')).toHaveLength(1);
    expect(screen.getAllByText('03.10')).toHaveLength(1);
    const keyWarnings = consoleError.mock.calls.filter((call) =>
      String(call[0]).includes('same key'),
    );
    consoleError.mockRestore();
    expect(keyWarnings).toEqual([]);
  });

  it('draws no day axis for a one-day presence series', async () => {
    stubFetch({ dailyRange: [`${YEAR}-10-02`, `${YEAR}-10-02`] });
    await renderPage();
    expect(await screen.findByRole('heading', { level: 3, name: 'Праймтайм' })).toBeTruthy();
    expect(screen.queryByText('02.10')).toBeNull();
  });

  it('refuses a route id that is not a UUID without calling the API', async () => {
    const fetchMock = stubFetch();
    await renderPage('not-a-uuid');
    expect(screen.getByText('Некорректный идентификатор игрока')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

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
    expect(within(header).getByText('52%')).toBeTruthy();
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
    expect(back).toHaveAttribute('href', '/all-players');
    expect(header.firstElementChild).toBe(back);
    expect(back.nextElementSibling).toBe(avatar);
    expect(avatar.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(kick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    expect(within(rows[0] as HTMLElement).getByText(/причина: руин админки/)).toBeTruthy();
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
    expect(posts.some((post) => post.url === '/api/v1/moderation-actions/bulk')).toBe(false);
  });

  it('bans from the popover: a reason is required and the term goes to the API', async () => {
    stubFetch({ permissions: ['mod:ban_temp', 'mod:ban_perm'], openSession: true });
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
        url: '/api/v1/moderation-actions/bulk',
        body: {
          server_id: 'srv-1',
          action_type: 'ban',
          player_ids: [PLAYER_ID],
          reason: 'читы',
          ban_length: '7d',
          ban_subject: 'eos',
          confirm_bulk: true,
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

  it('kicks from the popover with the kick count and a default reason', async () => {
    stubFetch({ permissions: ['mod:kick'], openSession: true });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Кикнуть' }));
    const dialog = screen.getByRole('dialog', { name: 'Кикнуть CurrentNick?' });
    expect(await within(dialog).findByText('Уже выдано киков: 3')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Кикнуть' }));
    });
    await waitFor(() =>
      expect(posts).toContainEqual(
        expect.objectContaining({
          url: '/api/v1/moderation-actions/bulk',
          body: expect.objectContaining({ action_type: 'kick', reason: 'Кик администратором' }),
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
        pattern: 'CurrentNick',
        match_type: 'exact',
        action: 'kick',
        reason: null,
        is_active: true,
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

  it('shows the role in force with its comment, who gave it and when', async () => {
    stubFetch({
      role: {
        id: 'r',
        name: 'VIP',
        color: 'amber',
        is_system_role: false,
        role_expires_at: null,
        role_comment: 'Старший администратор',
        assigned_at: iso(10, 19),
        assigned_by_name: 'Afraidist',
      },
    });
    await renderPage();
    const list = await screen.findByRole('list', { name: 'Действующие роли и VIP' });
    expect(within(list).getByText('VIP навсегда')).toBeTruthy();
    expect(within(list).getByText('Старший администратор · выдал Afraidist')).toBeTruthy();
    expect(within(list).getByText('19.10')).toBeTruthy();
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
    const altBadge = screen.getByRole('link', { name: /ещё 2 аккаунта/ });
    expect(altBadge.getAttribute('href')).toBe('/all-players/b1e2c3d4-0000-0000-0000-000000000009');
    expect(ips[1]?.textContent).toContain('10.0.0.1');
    expect(ips[0]?.querySelector('.fi-ru')).toBeTruthy();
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
    expect(await screen.findByText('Tanks')).toBeTruthy();
    expect(screen.getByText('AFU_Grenadier_02')).toBeTruthy();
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
