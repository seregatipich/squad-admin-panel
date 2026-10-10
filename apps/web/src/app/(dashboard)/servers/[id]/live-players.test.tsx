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
    },
    { team_id: 1, squad_id: 2, name: 'INF', size: 2, locked: true, is_command_squad: false },
    { team_id: 2, squad_id: 1, name: 'БМП', size: 2, locked: false, is_command_squad: false },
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
    expect(typeof LivePlayers).toBe('function');
  });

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
      // Один на каждый отряд, у пула «без отряда» кнопки нет.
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
    'hides the message action in the player card without the chat permission',
    async () => {
      render(<LivePlayers serverId="srv-1" canChat={false} />);
      await screen.findByText('Leader');
      fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
      const card = await screen.findByRole('dialog');
      expect(within(card).queryByRole('button', { name: 'Сообщение' })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'offers the message action inside the player card for a resolved roster player',
    async () => {
      render(<LivePlayers serverId="srv-1" canChat={true} />);
      await screen.findByText('Leader');
      fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
      const card = await screen.findByRole('dialog');
      expect(within(card).getByRole('button', { name: 'Сообщение' })).toBeInTheDocument();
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
      // Глобального «Выделить всех» в шапке больше нет — выделение живёт в
      // отряде, где оно и осмысленно.
      expect(screen.queryByLabelText('Выделить всех')).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText(/Выделить отряд: Команда 1 · Отряд 2/));
      // В отряде 2 сопоставлен с профилем только Leader.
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
  /** Имена игроков в порядке появления в DOM внутри данного региона. */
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
      // Идентификаторы ушли из колонок, но остались в подсказке имени.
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
      // Раскладка по умолчанию растягивает элементы грида по высоте самого
      // высокого: колонка команды с меньшим числом игроков получала пустой
      // хвост. `items-start` оставляет каждой команде её собственную высоту.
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
      // Командирский отряд первым, хотя у него не наименьший номер во всех фикстурах.
      expect(squadHeaders).toEqual(['1Command Squad1/9', '2INFОтряд закрыт для входа2/9']);
      // Замок несёт подпись для скринридера и подсказку — не только цвет.
      const lock = screen.getByTitle('Отряд закрыт для входа');
      expect(lock).toHaveTextContent('Отряд закрыт для входа');
      expect(lock.querySelector('svg')).not.toBeNull();
      // Кит рисуется иконкой из public/, имя кита живёт в alt картинки.
      expect(screen.getByRole('img', { name: 'Rifleman' })).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'repeats the «Игрок / На сервере» captions under each squad header, above its players',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      const usa = screen.getByRole('region', { name: 'United States Army' });
      // Обе группы команды — командирский отряд и «INF» — несут свою строку
      // подписей: единой шапки на всю таблицу больше нет.
      const captionRows = Array.from(usa.querySelectorAll('tbody tr')).filter((row) =>
        row.querySelector('td[aria-hidden="true"]'),
      );
      expect(captionRows).toHaveLength(2);
      for (const row of captionRows) {
        expect(row).toHaveTextContent('Игрок');
        expect(row).toHaveTextContent('На сервере');
        // Подпись стоит сразу под шапкой отряда и прямо над его первым игроком.
        expect(row.previousElementSibling?.querySelector('th[scope="colgroup"]')).not.toBeNull();
        expect(row.nextElementSibling?.querySelector('td button.truncate')).not.toBeNull();
      }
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

      busState = 'open';
      view.rerender(<LivePlayers serverId="srv-1" />);
      await waitFor(() => expect(fetchMock.mock.calls.length).toBe(callsWhileDown + 1));

      // Повторный рендер без смены состояния шины ничего не перечитывает.
      view.rerender(<LivePlayers serverId="srv-1" />);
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

      // Событие другого сервера трогать список не должно.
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
    'offers one card action per granted key, and none for an unresolved player',
    async () => {
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:warn', 'mod:kick']} />);
      await screen.findByText('Leader');
      fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
      const card = await screen.findByRole('dialog');
      expect(within(card).getByRole('button', { name: 'Предупредить' })).toBeInTheDocument();
      expect(within(card).getByRole('button', { name: 'Кикнуть' })).toBeInTheDocument();
      // Только `mod:ban_temp`/`mod:ban_perm` открывают бан.
      expect(within(card).queryByRole('button', { name: 'Забанить' })).not.toBeInTheDocument();

      // `Mate` не сопоставлен с профилем панели — целью действия быть не
      // может, и карточка не показывает действий вовсе.
      fireEvent.click(within(card).getByRole('button', { name: 'Закрыть' }));
      fireEvent.click(screen.getByRole('button', { name: 'Mate' }));
      const mateCard = await screen.findByRole('dialog');
      expect(within(mateCard).queryByRole('button', { name: 'Кикнуть' })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'opens the player card from the name, and the dossier from the card',
    async () => {
      render(<LivePlayers serverId="srv-1" />);
      await screen.findByText('Leader');
      // Имени больше не ссылка: клик открывает карточку действий по центру.
      fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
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
    'refuses to kick without a reason and posts a single-target kick once one is given',
    async () => {
      const fetchMock = stubRosterFetch();
      render(<LivePlayers serverId="srv-1" modPermissions={['mod:kick']} />);
      await screen.findByText('Leader');

      // Быстрые действия переехали из строки в карточку: клик по имени,
      // затем крупная кнопка — карточка при этом закрывается, диалог
      // модерации открывается вместо неё.
      fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
      const card = await screen.findByRole('dialog');
      fireEvent.click(within(card).getByRole('button', { name: 'Кикнуть' }));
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

      fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
      const card = await screen.findByRole('dialog');
      fireEvent.click(within(card).getByRole('button', { name: 'Забанить' }));
      await screen.findByRole('heading', { name: 'Забанить игрока' });

      expect(screen.getByLabelText(/Срок бана/)).toBeInTheDocument();
      // Пермач доступен только с `mod:ban_perm`.
      expect(screen.queryByRole('option', { name: 'Пермач' })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/количество целей/i)).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/Причина/), { target: { value: 'читы' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Забанить' }));
      });

      await waitFor(() => expect(bulkPosts(fetchMock)).toHaveLength(1));
      const body = JSON.parse(String(bulkPosts(fetchMock)[0]?.[1]?.body));
      // Дефолтный срок — первый пресет BAN_LENGTHS ('1h' с часовыми пресетами).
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

      fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
      const card = await screen.findByRole('dialog');
      fireEvent.click(within(card).getByRole('button', { name: 'Предупредить' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Leader' }));
    const card = await screen.findByRole('dialog');
    fireEvent.click(within(card).getByRole('button', { name: 'Предупредить' }));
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
    'applies the newest roster when an older request resolves last',
    async () => {
      // Только ответы ростера откладываем — параллельная сводка меток
      // отвечает сразу и в гонке не участвует.
      const replies: Array<(response: Response) => void> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          if (!String(url).endsWith('/roster')) {
            return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
          }
          return new Promise<Response>((resolve) => {
            replies.push(resolve);
          });
        }),
      );
      render(<LivePlayers serverId="srv-1" />);
      await waitFor(() => expect(replies).toHaveLength(1));
      act(() => rosterEventHandler?.({ data: { server_id: 'srv-1' } }));
      await waitFor(() => expect(replies).toHaveLength(2));

      await act(async () => {
        replies[1]?.(new Response(JSON.stringify(ROSTER)));
      });
      await act(async () => {
        replies[0]?.(new Response(JSON.stringify({ ...ROSTER, players: [] })));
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
