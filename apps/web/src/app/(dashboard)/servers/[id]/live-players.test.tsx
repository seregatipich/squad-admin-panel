// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Подписка на шину — основной путь обновления списка, поэтому тест забирает
 * обработчик и вызывает его сам вместо ожидания таймера.
 */
let rosterEventHandler: ((event: { data: { server_id: string } }) => void) | null = null;
let busState: 'connecting' | 'open' | 'closed' = 'open';
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: vi.fn(
    (kind: string, handler: (event: { data: { server_id: string } }) => void) => {
      if (kind === 'rcon.roster') rosterEventHandler = handler;
    },
  ),
  useLiveBusState: vi.fn(() => busState),
}));

import { LivePlayers } from './live-players';

const TEST_TIMEOUT_MS = 15_000;

/**
 * Команда 1: отряд 2 (Leader — командир, Mate) и командирский отряд 1 (Cmd).
 * Команда 2: отряд 1 (Zulu, Yankee — командир) — командир нарочно идёт в данных вторым
 * и позже по алфавиту, чтобы порядок в DOM доказывал сортировку, а не порядок
 * ответа. Только у Leader, Cmd и Yankee есть `player_id`.
 */
const ROSTER = {
  polled_at: '2026-07-09T10:00:00.000Z',
  players: [
    {
      player_id: '019e2000-0000-7000-8000-0000000000aa',
      rcon_id: 0,
      eos_id: 'eos-leader',
      steam_id64: '76561198000000001',
      name: 'Leader',
      team_id: 1,
      squad_id: 2,
      is_leader: true,
      role: 'USA_SL_01',
      first_seen_at: '2026-07-09T09:55:00.000Z',
    },
    {
      player_id: null,
      rcon_id: 1,
      eos_id: 'eos-mate',
      steam_id64: '76561198000000002',
      name: 'Mate',
      team_id: 1,
      squad_id: 2,
      is_leader: false,
      role: 'USA_Rifleman_01',
      first_seen_at: '2026-07-09T09:56:00.000Z',
    },
    {
      player_id: '019e2000-0000-7000-8000-0000000000cc',
      rcon_id: 2,
      eos_id: 'eos-cmd',
      steam_id64: '76561198000000003',
      name: 'Cmd',
      team_id: 1,
      squad_id: 1,
      is_leader: true,
      role: 'USA_SL_02',
      first_seen_at: '2026-07-09T09:50:00.000Z',
    },
    {
      player_id: null,
      rcon_id: 3,
      eos_id: 'eos-zulu',
      steam_id64: '76561198000000004',
      name: 'Zulu',
      team_id: 2,
      squad_id: 1,
      is_leader: false,
      role: 'RGF_Medic_01',
      first_seen_at: '2026-07-09T09:57:00.000Z',
    },
    {
      player_id: '019e2000-0000-7000-8000-0000000000bb',
      rcon_id: 4,
      eos_id: 'eos-yankee',
      steam_id64: '76561198000000005',
      name: 'Yankee',
      team_id: 2,
      squad_id: 1,
      is_leader: true,
      role: 'RGF_SL_01',
      first_seen_at: '2026-07-09T09:58:00.000Z',
    },
  ],
  teams: [
    { team_id: 1, name: 'United States Army' },
    { team_id: 2, name: 'Russian Ground Forces' },
  ],
  squads: [
    {
      team_id: 1,
      squad_id: 1,
      name: 'Command Squad',
      size: 1,
      locked: false,
      is_command_squad: true,
      creator_eos_id: 'eos-cmd',
    },
    {
      team_id: 1,
      squad_id: 2,
      name: 'INF',
      size: 2,
      locked: true,
      is_command_squad: false,
      creator_eos_id: 'eos-leader',
    },
    {
      team_id: 2,
      squad_id: 1,
      name: 'БМП',
      size: 2,
      locked: false,
      is_command_squad: false,
      creator_eos_id: null,
    },
  ],
};

/** Ростер на GET, отчёт «применено» на POST массового действия. */
function stubRosterFetch(
  bulkResult: { applied: number; failed: number; results: unknown[] } = {
    applied: 1,
    failed: 0,
    results: [{ player_id: 'x', status: 'applied' }],
  },
  roster: unknown = ROSTER,
) {
  const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return Promise.resolve(new Response(JSON.stringify(bulkResult), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify(roster), { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function bulkPosts(fetchMock: ReturnType<typeof stubRosterFetch>) {
  return fetchMock.mock.calls.filter(
    (call) => call[0] === '/api/v1/moderation-actions/bulk' && call[1]?.method === 'POST',
  );
}

beforeEach(() => {
  rosterEventHandler = null;
  busState = 'open';
  stubRosterFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('LivePlayers', () => {
  it('is a valid React component', () => {
    expect(LivePlayers).toBeDefined();
    expect(typeof LivePlayers).toBe('object');
  });

  it(
    'renders every team roster table in the compact dense layout (#26)',
    async () => {
      render(<LivePlayers serverId="srv-1" canChat={true} />);
      await screen.findByText('Leader');
      const tables = screen.getAllByRole('table');
      expect(tables.length).toBeGreaterThanOrEqual(2);
      for (const table of tables) {
        expect(table.className).toContain('[&_tr]:h-8');
        expect(table.className).toContain('[&_td]:py-1');
      }
      expect(screen.getByRole('button', { name: 'Leader' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Сообщение игроку: Leader' })).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides the per-squad message button without the chat permission',
    async () => {
      render(<LivePlayers serverId="srv-1" canChat={false} />);
      await screen.findByText('Leader');
      expect(screen.queryByRole('button', { name: /сообщение отряду/i })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows a per-squad message button with the chat permission',
    async () => {
      render(<LivePlayers serverId="srv-1" canChat={true} />);
      await screen.findByText('Leader');
      const buttons = screen.getAllByRole('button', { name: /сообщение отряду/i });
      expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
        'Сообщение отряду: Команда 1 · Отряд 1 «Command Squad»',
        'Сообщение отряду: Команда 1 · Отряд 2 «INF»',
        'Сообщение отряду: Команда 2 · Отряд 1 «БМП»',
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides the per-player message button without the chat permission',
    async () => {
      render(<LivePlayers serverId="srv-1" canChat={false} />);
      await screen.findByText('Leader');
      expect(screen.queryByRole('button', { name: /сообщение игроку/i })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows a per-player message button for a resolved roster player',
    async () => {
      render(<LivePlayers serverId="srv-1" canChat={true} />);
      await screen.findByText('Leader');
      const buttons = screen.getAllByRole('button', { name: /сообщение игроку/i });
      expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
        'Сообщение игроку: Cmd',
        'Сообщение игроку: Leader',
        'Сообщение игроку: Yankee',
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'carries no «Забанить ник» control in the roster row',
    async () => {
      // Бан ника живёт в чате и в архиве чата, где виден сам ник; в строке
      // ростера он занимал место, которое нужно имени игрока.
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:ban_perm']} />);
      await screen.findByText('Leader');
      expect(screen.queryByRole('button', { name: /забанить ник/i })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'hides the bulk selection column without any mod:* catalog key',
    async () => {
      render(<LivePlayers serverId="srv-1" modPermissions={[]} />);
      await screen.findByText('Leader');
      expect(screen.queryByLabelText('Выбрать игрока: Leader')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'offers a checkbox only for roster rows with a resolved player id',
    async () => {
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:kick']} />);
      await screen.findByText('Leader');
      expect(screen.getByLabelText('Выбрать игрока: Leader')).toBeEnabled();
      expect(screen.getByLabelText('Выбрать игрока: Mate')).toBeDisabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reveals the bulk action bar once a player is selected and clears it again',
    async () => {
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:kick']} />);
      await screen.findByText('Leader');
      expect(screen.queryByRole('button', { name: 'Массовое действие' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByLabelText('Выбрать игрока: Leader'));
      expect(screen.getByText('Выбрано: 1')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Массовое действие' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Снять выделение' }));
      expect(screen.queryByRole('button', { name: 'Массовое действие' })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'selects a whole squad from its header',
    async () => {
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:kick', 'mod:ban_perm']} />);
      await screen.findByText('Leader');
      expect(screen.queryByLabelText('Выделить всех')).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText(/Выделить отряд: Команда 1 · Отряд 2/));
      expect(screen.getByText('Выбрано: 1')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'opens the bulk moderation modal with the selected targets',
    async () => {
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:kick']} />);
      await screen.findByText('Leader');
      fireEvent.click(screen.getByLabelText('Выбрать игрока: Leader'));
      fireEvent.click(screen.getByRole('button', { name: 'Массовое действие' }));
      expect(await screen.findByText('Выбрано игроков: 1')).toBeInTheDocument();
      expect(screen.getByLabelText('Действие')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not silently re-select a player who left and rejoined the server',
    async () => {
      // First reload after the selection: Leader has left the server.
      // Second reload: Leader has reconnected under the same player_id.
      const rosterWithoutLeader = {
        ...ROSTER,
        players: ROSTER.players.filter((player) => player.name !== 'Leader'),
      };
      let rosterToServe: unknown = ROSTER;
      const fetchMock = vi.fn((_url: string) =>
        Promise.resolve(new Response(JSON.stringify(rosterToServe), { status: 200 })),
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<LivePlayers serverId="srv-1" modPermissions={['mod:kick']} />);
      await screen.findByText('Leader');
      fireEvent.click(screen.getByLabelText('Выбрать игрока: Leader'));
      expect(screen.getByText('Выбрано: 1')).toBeInTheDocument();

      // Leader disconnects: the bulk bar must disappear (bulkTargets already
      // excludes anyone outside the current roster).
      rosterToServe = rosterWithoutLeader;
      await act(async () => {
        rosterEventHandler?.({ data: { server_id: 'srv-1' } });
      });
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Массовое действие' })).not.toBeInTheDocument(),
      );

      // Leader reconnects with the same player_id. A stale `selected` entry
      // would silently re-include them in the bulk target set without the
      // moderator re-checking the box.
      rosterToServe = ROSTER;
      await act(async () => {
        rosterEventHandler?.({ data: { server_id: 'srv-1' } });
      });
      await screen.findByText('Leader');
      expect(screen.queryByRole('button', { name: 'Массовое действие' })).not.toBeInTheDocument();
      expect(screen.getByLabelText('Выбрать игрока: Leader')).not.toBeChecked();
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — колонки команд и порядок в отряде', () => {
  function namesIn(region: HTMLElement): string[] {
    return Array.from(region.querySelectorAll('tbody tr'))
      .map(
        (row) =>
          row.querySelector('td button.truncate, td > span > span.truncate')?.textContent?.trim() ??
          '',
      )
      .filter((name) => name.length > 0);
  }

  it(
    'renders one column per team, titled by faction, with counts',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const usa = screen.getByRole('region', { name: 'United States Army' });
      const rgf = screen.getByRole('region', { name: 'Russian Ground Forces' });
      expect(usa).toHaveTextContent('3 игрока · 2 отряда');
      expect(rgf).toHaveTextContent('2 игрока · 1 отряд');
      expect(namesIn(usa)).toEqual(['Cmd', 'Leader', 'Mate']);
      expect(namesIn(rgf)).toEqual(['Yankee', 'Zulu']);
      expect(screen.queryByText('76561198000000001')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Leader' })).toHaveAttribute(
        'title',
        expect.stringContaining('SteamID64: 76561198000000001'),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'lets each team column keep its own height instead of stretching to the tallest',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const grid = screen.getByRole('region', { name: 'United States Army' }).parentElement;
      // `items-start`: колонка команды с меньшим числом игроков не растягивается до высоты соседней.
      expect(grid).toHaveClass('items-start');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'puts the squad leader first even when the roster lists them last',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const rgf = screen.getByRole('region', { name: 'Russian Ground Forces' });
      expect(namesIn(rgf)).toEqual(['Yankee', 'Zulu']);
      const yankeeRow = screen.getByRole('button', { name: 'Yankee' }).closest('tr');
      expect(
        within(yankeeRow as HTMLElement).getByRole('img', { name: 'Командир отряда' }),
      ).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows squad names, the lock icon, occupancy and the kit from the snapshot',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const usa = screen.getByRole('region', { name: 'United States Army' });
      const squadHeaders = Array.from(usa.querySelectorAll('th[scope="colgroup"]')).map((header) =>
        header.textContent?.replace(/\s+/g, ' ').trim(),
      );
      expect(squadHeaders).toEqual(['1Command Squad1/9', '2INFОтряд закрыт для входа2/9']);
      const lock = screen.getByTitle('Отряд закрыт для входа');
      expect(lock).toHaveTextContent('Отряд закрыт для входа');
      expect(lock.querySelector('svg')).not.toBeNull();
      expect(screen.getByRole('img', { name: 'Rifleman' })).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the match faction next to the unit name, and the faction alone when the unit is unnamed',
    async () => {
      stubRosterFetch(undefined, {
        ...ROSTER,
        teams: [{ team_id: 1, name: '58th Motorized Brigade' }],
        team_factions: [
          { team_id: 1, faction: 'Russian Ground Forces' },
          { team_id: 2, faction: 'United States Army' },
        ],
      });
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const named = screen.getByRole('region', { name: '58th Motorized Brigade' });
      expect(named).toHaveTextContent('Команда 1 · Russian Ground Forces');
      const unnamed = screen.getByRole('region', { name: 'Команда 2' });
      expect(unnamed).toHaveTextContent('United States Army');
      expect(unnamed).not.toHaveTextContent('Команда 2 ·');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'falls back to «Команда N» / «Отряд N» and still renders both columns without the snapshot',
    async () => {
      stubRosterFetch(undefined, {
        polled_at: ROSTER.polled_at,
        players: ROSTER.players.filter((player) => player.team_id === 1),
      });
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      expect(screen.getByRole('region', { name: 'Команда 1' })).toHaveTextContent('Отряд 2');
      const empty = screen.getByRole('region', { name: 'Команда 2' });
      expect(empty).toHaveTextContent('0 игроков');
      expect(empty).toHaveTextContent('В этой команде пока никого нет');
      expect(screen.queryByText('закрыт')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'never polls on a timer — the list is driven by the bus alone',
    async () => {
      vi.useFakeTimers();
      try {
        const fetchMock = stubRosterFetch();
        render(<LivePlayers serverId="srv-1" />);
        // Первая загрузка — не таймер, а монтирование. Помимо ростера монтируется
        // ещё запрос сводки меток, поэтому считаем только вызовы самого ростера.
        const rosterCalls = () =>
          fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/roster'));
        await vi.waitFor(() => expect(rosterCalls()).toHaveLength(1));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(120_000);
        });
        expect(rosterCalls()).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    're-reads the roster once the bus comes back, because events were lost while it was down',
    async () => {
      busState = 'closed';
      const fetchMock = stubRosterFetch();
      const view = render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const callsWhileDown = fetchMock.mock.calls.length;

      // LivePlayers is memoized: the mocked bus state is read only when its
      // props change, so each rerender flips a prop that does not affect loading.
      busState = 'open';
      view.rerender(<LivePlayers serverId="srv-1" canChat={false} />);
      await waitFor(() => expect(fetchMock.mock.calls.length).toBe(callsWhileDown + 1));

      view.rerender(<LivePlayers serverId="srv-1" canChat />);
      expect(fetchMock.mock.calls.length).toBe(callsWhileDown + 1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reloads the roster the moment a live event arrives, without waiting for the timer',
    async () => {
      const fetchMock = stubRosterFetch();
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const callsAfterLoad = fetchMock.mock.calls.length;

      await act(async () => {
        rosterEventHandler?.({ data: { server_id: 'srv-other' } });
      });
      expect(fetchMock.mock.calls.length).toBe(callsAfterLoad);

      await act(async () => {
        rosterEventHandler?.({ data: { server_id: 'srv-1' } });
      });
      await waitFor(() => expect(fetchMock.mock.calls.length).toBe(callsAfterLoad + 1));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the roster without any poll-freshness status next to the header',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      expect(screen.queryByText(/каждые 30 секунд/)).not.toBeInTheDocument();
      expect(screen.queryByText(/обновляется каждые/)).not.toBeInTheDocument();
      expect(screen.queryByText(/обновлено/)).not.toBeInTheDocument();
      expect(screen.queryByTitle(/последний опрос сервера/)).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps players without a team in their own block instead of dropping them',
    async () => {
      stubRosterFetch(undefined, {
        ...ROSTER,
        players: [
          ...ROSTER.players,
          {
            player_id: null,
            rcon_id: 9,
            eos_id: 'eos-ghost',
            steam_id64: null,
            name: 'Ghost',
            team_id: null,
            squad_id: null,
            is_leader: false,
            role: null,
            first_seen_at: null,
          },
        ],
      });
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const block = screen.getByRole('region', { name: 'Без команды' });
      expect(namesIn(block)).toEqual(['Ghost']);
      expect(block).toHaveTextContent('1 игрок');
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — быстрые действия над игроком', () => {
  it(
    'hides the row actions without the matching mod:* keys',
    async () => {
      render(<LivePlayers serverId="srv-1" modPermissions={[]} />);
      await screen.findByText('Leader');
      expect(
        screen.queryByRole('button', { name: 'Предупредить: Leader' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Кик: Leader' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Бан: Leader' })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows one row action per granted key, and only for a resolved roster player',
    async () => {
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:warn', 'mod:kick']} />);
      await screen.findByText('Leader');
      expect(screen.getByRole('button', { name: 'Предупредить: Leader' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Кик: Leader' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Бан: Leader' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Кик: Mate' })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'opens the player card from the name, and the dossier from the card',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Открыть карточку' }));
      const card = await screen.findByRole('dialog');
      expect(within(card).getByRole('link', { name: 'Профиль' })).toHaveAttribute(
        'href',
        '/all-players/019e2000-0000-7000-8000-0000000000aa',
      );
      expect(screen.queryByRole('link', { name: /досье/i })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'opens the card straight from the name when the browser has no clipboard',
    async () => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      try {
        render(<LivePlayers serverId="srv-1" />);
        await screen.findByText('Leader');
        fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to kick without a reason and posts a single-target kick once one is given',
    async () => {
      const fetchMock = stubRosterFetch();
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:kick']} />);
      await screen.findByText('Leader');

      fireEvent.click(screen.getByRole('button', { name: 'Кик: Leader' }));
      expect(await screen.findByRole('heading', { name: 'Кикнуть игрока' })).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Кик' }));
      });
      expect(await screen.findByRole('alert')).toHaveTextContent('Укажите причину');
      expect(bulkPosts(fetchMock)).toHaveLength(0);

      fireEvent.change(screen.getByLabelText(/Причина/), { target: { value: 'тимкил' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Кик' }));
      });

      await waitFor(() => expect(bulkPosts(fetchMock)).toHaveLength(1));
      const body = JSON.parse(String(bulkPosts(fetchMock)[0]?.[1]?.body));
      expect(body).toMatchObject({
        server_id: 'srv-1',
        action_type: 'kick',
        player_ids: ['019e2000-0000-7000-8000-0000000000aa'],
        reason: 'тимкил',
        confirm_bulk: true,
      });
      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: 'Кикнуть игрока' })).not.toBeInTheDocument(),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'asks a single ban for a duration but not for the bulk count challenge',
    async () => {
      const fetchMock = stubRosterFetch();
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:ban_temp']} />);
      await screen.findByText('Leader');

      fireEvent.click(screen.getByRole('button', { name: 'Бан: Leader' }));
      await screen.findByRole('heading', { name: 'Забанить игрока' });

      expect(screen.getByLabelText(/Срок бана/)).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: 'Навсегда' })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/количество целей/i)).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/Причина/), { target: { value: 'читы' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Забанить' }));
      });

      await waitFor(() => expect(bulkPosts(fetchMock)).toHaveLength(1));
      const body = JSON.parse(String(bulkPosts(fetchMock)[0]?.[1]?.body));
      expect(body).toMatchObject({ action_type: 'ban', ban_length: '1h' });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the dialog open and explains why a target was not affected',
    async () => {
      stubRosterFetch({
        applied: 0,
        failed: 1,
        results: [
          {
            player_id: '019e2000-0000-7000-8000-0000000000aa',
            status: 'failed',
            error: 'target_offline',
          },
        ],
      });
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:warn']} />);
      await screen.findByText('Leader');

      fireEvent.click(screen.getByRole('button', { name: 'Предупредить: Leader' }));
      fireEvent.change(await screen.findByLabelText(/Причина/), { target: { value: 'мат' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Предупредить' }));
      });

      expect(await screen.findByRole('alert')).toHaveTextContent('Игрок не в сети');
      expect(screen.getByRole('heading', { name: 'Предупредить игрока' })).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — карточка игрока следует за ростером', () => {
  const LEADER_ID = '019e2000-0000-7000-8000-0000000000aa';

  function movedRoster(leaderPatch: Partial<(typeof ROSTER.players)[number]>) {
    return {
      ...ROSTER,
      players: ROSTER.players.map((player) =>
        player.eos_id === 'eos-leader' ? { ...player, ...leaderPatch } : player,
      ),
    };
  }

  async function openLeaderCard(roster: () => unknown) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          new Response(
            JSON.stringify(String(url).endsWith('/roster') ? roster() : { items: [], actions: [] }),
            { status: 200 },
          ),
        ),
      ),
    );
    render(<LivePlayers serverId="srv-1" />);
    await screen.findByText('Leader');
    fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Открыть карточку' }));
    return screen.findByRole('dialog');
  }

  async function refreshRoster() {
    await act(async () => {
      rosterEventHandler?.({ data: { server_id: 'srv-1' } });
    });
  }

  it(
    'shows the new team and squad on an open card after the player is moved',
    async () => {
      let current: unknown = ROSTER;
      const card = await openLeaderCard(() => current);
      expect(within(card).getByText(/Команда 1 · Отряд 2/)).toBeInTheDocument();

      current = movedRoster({ team_id: 2, squad_id: 1 });
      await refreshRoster();

      await waitFor(() =>
        expect(within(card).getByText(/Команда 2 · Отряд 1/)).toBeInTheDocument(),
      );
      expect(within(card).queryByText(/Команда 1 · Отряд 2/)).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the last known data on the card when the player leaves the server',
    async () => {
      let current: unknown = ROSTER;
      const card = await openLeaderCard(() => current);

      current = {
        ...ROSTER,
        players: ROSTER.players.filter((player) => player.eos_id !== 'eos-leader'),
      };
      await refreshRoster();
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Предупредить: Leader' })).toBeNull(),
      );

      expect(within(card).getByText(/Команда 1 · Отряд 2/)).toBeInTheDocument();
      expect(within(card).getByRole('link', { name: 'Профиль' })).toHaveAttribute(
        'href',
        `/all-players/${LEADER_ID}`,
      );
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — шаблоны в окне модерации', () => {
  it(
    'substitutes the server display name for {server} in a picked template',
    async () => {
      const template = {
        id: 't-1',
        title: 'Правила',
        body: '{player}, правила сервера {server}',
        category: 'warn',
        locale: 'ru',
        sort_order: 0,
        is_enabled: true,
        created_by: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      };
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) =>
          Promise.resolve(
            new Response(
              JSON.stringify(String(url).includes('message-templates') ? [template] : ROSTER),
            ),
          ),
        ),
      );
      render(
        <LivePlayers
          serverId="srv-1"
          serverName="Deadline Training"
          modPermissions={['mod:warn']}
        />,
      );
      await screen.findByText('Leader');

      fireEvent.click(screen.getByRole('button', { name: 'Предупредить: Leader' }));
      fireEvent.click(await screen.findByRole('button', { name: /правила/i }));

      expect(screen.getByLabelText(/Причина/)).toHaveValue(
        'Leader, правила сервера Deadline Training',
      );
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — шаблоны в личном и отрядном сообщении', () => {
  const template = {
    id: 't-1',
    title: 'Правила',
    body: '{player}, правила сервера {server}',
    category: 'warn',
    locale: 'ru',
    sort_order: 0,
    is_enabled: true,
    created_by: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          new Response(
            JSON.stringify(String(url).includes('message-templates') ? [template] : ROSTER),
          ),
        ),
      ),
    );
  });

  it(
    'names the server in a direct message built from a {server} template',
    async () => {
      render(<LivePlayers serverId="srv-1" serverName="Deadline Training" canChat />);
      await screen.findByText('Leader');

      fireEvent.click(screen.getByRole('button', { name: 'Сообщение игроку: Leader' }));
      fireEvent.click(await screen.findByRole('button', { name: /правила/i }));

      expect(screen.getByPlaceholderText(/текст сообщения/i)).toHaveValue(
        'Leader, правила сервера Deadline Training',
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'names the server in a squad message built from a {server} template',
    async () => {
      render(<LivePlayers serverId="srv-1" serverName="Deadline Training" canChat />);
      await screen.findByText('Leader');

      fireEvent.click(
        screen.getAllByRole('button', { name: /Сообщение отряду/ })[0] as HTMLElement,
      );
      fireEvent.click(await screen.findByRole('button', { name: /правила/i }));

      expect(screen.getByPlaceholderText(/текст сообщения/i)).toHaveValue(
        'Cmd, правила сервера Deadline Training',
      );
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — устойчивость к ответам API', () => {
  async function submitWarn(reply: Response) {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) =>
        Promise.resolve(init?.method === 'POST' ? reply : new Response(JSON.stringify(ROSTER))),
      ),
    );
    render(<LivePlayers serverId="srv-1" modPermissions={['mod:warn']} />);
    await screen.findByText('Leader');
    fireEvent.click(screen.getByRole('button', { name: 'Предупредить: Leader' }));
    fireEvent.change(await screen.findByLabelText(/Причина/), { target: { value: 'мат' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Предупредить' }));
    });
  }

  it(
    'shows a Russian message for a request-level 403 instead of the machine code',
    async () => {
      await submitWarn(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Недостаточно прав');
      expect(alert).not.toHaveTextContent('forbidden');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a body without results as a readable error, not a TypeError',
    async () => {
      await submitWarn(new Response(JSON.stringify({ applied: 1 }), { status: 200 }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Некорректный ответ сервера');
      expect(alert).not.toHaveTextContent('Cannot read');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not abort a roster request that is still in flight when another roster event arrives',
    async () => {
      // Только ответы ростера откладываем — параллельная сводка меток
      // отвечает сразу и в гонке не участвует.
      const rosterCalls: Array<{ signal: AbortSignal | undefined; reply: (r: Response) => void }> =
        [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string, init?: RequestInit) => {
          if (!String(url).endsWith('/roster')) {
            return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
          }
          return new Promise<Response>((resolve) => {
            rosterCalls.push({ signal: init?.signal ?? undefined, reply: resolve });
          });
        }),
      );
      render(<LivePlayers serverId="srv-1" />);
      await waitFor(() => expect(rosterCalls).toHaveLength(1));
      act(() => rosterEventHandler?.({ data: { server_id: 'srv-1' } }));
      act(() => rosterEventHandler?.({ data: { server_id: 'srv-1' } }));

      expect(rosterCalls).toHaveLength(1);
      expect(rosterCalls[0]?.signal?.aborted).toBe(false);
      await act(async () => {
        rosterCalls[0]?.reply(new Response(JSON.stringify(ROSTER)));
      });

      expect(await screen.findByText('Leader')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — корона создателя отряда', () => {
  it(
    'shows the creator crown next to the name only for a player who has one',
    async () => {
      // Красная корона — у не-командира: у командира `is_leader` уже рисует
      // серую, поэтому фикстура вешает создательскую корону на Mate.
      stubRosterFetch(undefined, {
        ...ROSTER,
        players: ROSTER.players.map((player) => ({
          ...player,
          squad_crown:
            player.name === 'Mate'
              ? {
                  color: 'red',
                  squads: [
                    {
                      squad_name: 'INF',
                      team_id: 1,
                      squad_id: 2,
                      created_at: '2026-07-09T09:55:00.000Z',
                      handoffs: [
                        { to_name: 'Leader', reason: 'passed', at: '2026-07-09T09:58:00.000Z' },
                      ],
                      disbanded_at: null,
                      abandoned_at: null,
                    },
                  ],
                }
              : null,
        })),
      });
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const crowns = screen.getAllByRole('img', { name: /Создал отряд/ });
      expect(crowns).toHaveLength(1);
      expect(crowns[0]).toHaveAccessibleName(/передал командование: Leader/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows no crown when the roster carries none',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      expect(screen.queryAllByRole('img', { name: /Создал отряд/ })).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — нагрузка на API и таймеры', () => {
  it(
    'не листает /api/v1/players ради часов игры: они приходят в ответе ростера',
    async () => {
      const fetchMock = stubRosterFetch();
      render(<LivePlayers serverId="srv-1" panelPermissions={['player:view']} />);
      await screen.findByText('Leader');
      await act(async () => {});

      const playerListCalls = fetchMock.mock.calls.filter(([url]) =>
        String(url).startsWith('/api/v1/players'),
      );
      expect(playerListCalls).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'помечает New по played_seconds из ростера, без отдельных запросов',
    async () => {
      const veteran = 200 * 3600;
      const roster = {
        ...ROSTER,
        players: ROSTER.players.map((player) => ({
          ...player,
          played_seconds: player.name === 'Leader' || player.name === 'Yankee' ? veteran : 3600,
        })),
      };
      stubRosterFetch(undefined, roster);
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');

      const rowOf = (name: string) => screen.getByText(name).closest('tr');
      expect(rowOf('Leader')).not.toHaveTextContent('New');
      expect(rowOf('Yankee')).not.toHaveTextContent('New');
      expect(rowOf('Cmd')).toHaveTextContent('New');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'ведёт колонку «На сервере» одним общим секундным таймером на весь ростер',
    async () => {
      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
      try {
        render(<LivePlayers serverId="srv-1" />);
        await screen.findByText('Leader');

        // The interval is registered by a passive effect, which React may flush
        // after the roster text is already on screen.
        await waitFor(() => {
          const everySecond = setIntervalSpy.mock.calls.filter(([, delay]) => delay === 1000);
          expect(everySecond).toHaveLength(1);
        });
      } finally {
        setIntervalSpy.mockRestore();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'останавливает общий таймер, когда ростер размонтирован',
    async () => {
      const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
      try {
        const view = render(<LivePlayers serverId="srv-1" />);
        await screen.findByText('Leader');
        const before = clearIntervalSpy.mock.calls.length;
        view.unmount();
        expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(before);
      } finally {
        clearIntervalSpy.mockRestore();
      }
    },
    TEST_TIMEOUT_MS,
  );
});

describe('LivePlayers — роспуск отряда', () => {
  it('не показывает «Распустить отряд» без права forceteamchange', async () => {
    render(<LivePlayers serverId="srv-1" />);
    await screen.findByText('Leader');
    expect(screen.queryByRole('button', { name: /распустить отряд/i })).not.toBeInTheDocument();
  });

  it('показывает кнопку у каждого отряда с правом', async () => {
    render(<LivePlayers serverId="srv-1" canSquadActions />);
    await screen.findByText('Leader');
    const buttons = screen.getAllByRole('button', { name: /распустить отряд/i });
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Распустить отряд: Команда 1 · Отряд 1 «Command Squad»',
      'Распустить отряд: Команда 1 · Отряд 2 «INF»',
      'Распустить отряд: Команда 2 · Отряд 1 «БМП»',
    ]);
  });

  it(
    'после подтверждения шлёт имя и создателя отряда и перечитывает ростер',
    async () => {
      const fetchMock = stubRosterFetch();
      render(<LivePlayers serverId="srv-1" canSquadActions />);
      await screen.findByText('Leader');
      const rosterReads = () =>
        fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length;
      const before = rosterReads();

      fireEvent.click(screen.getByRole('button', { name: /распустить отряд: .*«INF»/i }));
      fireEvent.click(await screen.findByRole('button', { name: /^распустить$/i }));

      await waitFor(() => expect(rosterReads()).toBeGreaterThan(before));
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(post?.[0]).toBe('/api/v1/servers/srv-1/squads/1/2/disband');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({
        expected_name: 'INF',
        expected_creator_eos_id: 'eos-leader',
      });
    },
    TEST_TIMEOUT_MS,
  );
});
