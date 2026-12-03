// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { moscowDayKey, presenceDailyPath } from '@/lib/presence-daily';
import { json } from '@/test-support';
import { PlayerActionCard } from './PlayerActionCard';
import { prefetchPlayerCard } from './player-card-prefetch';
import type { RosterPlayer } from './roster-format';

const PLAYER_ID = '1001';
const SERVER_ID = 'srv-1';
const ALL_PERMISSIONS = ['player:view', 'events:view', 'player:set_flags', 'mod:unban'];

const PLAYER: RosterPlayer = {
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

const ABILITIES = { warn: true, kick: true, ban: true };

const ACTIVE_BAN = {
  id: 1,
  player_id: 42,
  server_id: SERVER_ID,
  reason: 'читы',
  expires_at: null,
  created_at: '2026-07-01T10:00:00.000Z',
  revoked_at: null,
};

type Route = (url: string, init?: RequestInit) => Response | undefined;

/** Ответы API карточки; `routes` перекрывают умолчания по подстроке пути. */
function stubCardApi(routes: Array<[string, Route]> = []) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [part, route] of routes) {
      if (!url.includes(part)) continue;
      const response = route(url, init);
      if (response) return Promise.resolve(response);
    }
    if (url.includes('/presence/daily')) return Promise.resolve(json([]));
    if (url.endsWith(`/api/v1/players/${PLAYER_ID}`)) {
      return Promise.resolve(json({ online_servers: [SERVER_ID] }));
    }
    if (url.includes('active=true')) return Promise.resolve(json({ items: [], next_cursor: null }));
    if (url.includes('/moderation-actions'))
      return Promise.resolve(json({ items: [], next_cursor: null }));
    if (url.includes('/marks')) return Promise.resolve(json({ items: [] }));
    if (url.includes('/mark-types')) return Promise.resolve(json([]));
    if (url.includes('/dossier')) {
      return Promise.resolve(
        json({
          combat: { kills: 12, deaths: 0, teamkills: 0, kd: 12, matches: 3 },
          presence: { play_minutes: 0 },
          steam: null,
        }),
      );
    }
    if (url.includes('/sessions?')) return Promise.resolve(json({ items: [], next_cursor: null }));
    if (url.includes('/chat?')) return Promise.resolve(json({ items: [] }));
    if (url.includes('/combat?')) return Promise.resolve(json({ items: [], next_cursor: null }));
    return Promise.resolve(json({}));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function urlsOf(fetchMock: ReturnType<typeof stubCardApi>): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input));
}

async function renderCard(
  permissions: string[] = ALL_PERMISSIONS,
  canViewCombat = false,
  squadActions: { canSquadActions: boolean; onSquadAction: () => void; player?: RosterPlayer } = {
    canSquadActions: false,
    onSquadAction: () => {},
  },
) {
  const view = render(
    <PlayerActionCard
      player={squadActions.player ?? PLAYER}
      serverId={SERVER_ID}
      canChat={false}
      canSquadActions={squadActions.canSquadActions}
      onSquadAction={squadActions.onSquadAction}
      abilities={ABILITIES}
      panelPermissions={permissions}
      canViewCombat={canViewCombat}
      onClose={() => {}}
      onQuickAction={() => {}}
      onMessage={() => {}}
    />,
  );
  await act(async () => {});
  return view;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('PlayerActionCard — график активности', () => {
  it('просит у API окно 30 дней через from и не предлагает недельный', async () => {
    const fetchMock = stubCardApi();
    await renderCard();

    const dailyUrls = urlsOf(fetchMock).filter((url) => url.includes('/presence/daily'));
    expect(dailyUrls).toEqual([presenceDailyPath(PLAYER_ID, 30, Date.now())]);
    expect(screen.queryByText('7д')).not.toBeInTheDocument();
    expect(screen.getByText('30д')).toBeInTheDocument();
    expect(screen.getByText(/сейчас в игре/)).toBeInTheDocument();
  });

  it('при сбое показывает ошибку с повтором, а не пустой график', async () => {
    let failing = true;
    stubCardApi([
      ['/presence/daily', () => (failing ? json({ error: 'invalid_range' }, 400) : undefined)],
    ]);
    await renderCard();

    expect(await screen.findByText('Не удалось загрузить график активности.')).toBeInTheDocument();
    expect(screen.queryByText(/Наведите на столбец/)).not.toBeInTheDocument();

    failing = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    });
    await waitFor(() =>
      expect(screen.queryByText('Не удалось загрузить график активности.')).not.toBeInTheDocument(),
    );
    expect(screen.getByText(/Наведите на столбец/)).toBeInTheDocument();
  });

  it('график доступен с клавиатуры: подсказка дня по стрелкам и закрытие по Escape', async () => {
    stubCardApi([
      [
        '/presence/daily',
        () =>
          json([
            {
              day: moscowDayKey(Date.now()),
              server_id: SERVER_ID,
              play_minutes: 90,
              seed_minutes: 30,
              boost_minutes: 0,
            },
          ]),
      ],
    ]);
    await renderCard();

    const chart = screen.getByRole('slider', { name: /график ежедневной активности за 30 дней/i });
    chart.focus();
    fireEvent.keyDown(chart, { key: 'End' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('2ч');
    expect(chart).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id);

    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.keyDown(chart, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(screen.getByText(/выберите день стрелками/)).toBeInTheDocument();
  });

  it('не содержит демо-режима с синтетическими данными', async () => {
    stubCardApi();
    await renderCard();
    expect(screen.queryByRole('button', { name: 'демо' })).not.toBeInTheDocument();
  });
});

describe('PlayerActionCard — шапка и вкладки', () => {
  it('открывается на вкладке «История», как сказано в комментарии', async () => {
    stubCardApi();
    await renderCard();
    const selected = document.querySelector(
      '[aria-label="Разделы карточки игрока"] [aria-selected="true"]',
    );
    expect(selected).toHaveTextContent('История');
  });

  it('показывает «—» вместо K/D, когда смертей нет', async () => {
    stubCardApi();
    await renderCard();
    const tile = screen.getByText('K/D').closest('div');
    expect(tile).toHaveTextContent('—');
    expect(tile).not.toHaveTextContent('12.00');
  });

  it('показывает счётчик нарушений, когда они есть', async () => {
    stubCardApi();
    await renderCard(ALL_PERMISSIONS, false, {
      canSquadActions: false,
      onSquadAction: () => {},
      player: { ...PLAYER, violation_count: 2 },
    });
    expect(screen.getByText('Нарушений: 2')).toBeInTheDocument();
  });

  it('не показывает «Нарушений», когда их нет', async () => {
    stubCardApi();
    await renderCard(ALL_PERMISSIONS, false, {
      canSquadActions: false,
      onSquadAction: () => {},
      player: { ...PLAYER, violation_count: 0 },
    });
    expect(screen.queryByText(/Нарушений/)).not.toBeInTheDocument();
  });

  it('пустой EOS показывает прочерком', async () => {
    stubCardApi();
    render(
      <PlayerActionCard
        player={{ ...PLAYER, eos_id: '' }}
        serverId={SERVER_ID}
        canChat={false}
        abilities={ABILITIES}
        panelPermissions={ALL_PERMISSIONS}
        onClose={() => {}}
        onQuickAction={() => {}}
        onMessage={() => {}}
      />,
    );
    await act(async () => {});
    expect(screen.getByText('EOS').nextElementSibling).toHaveTextContent('—');
  });
});

describe('PlayerActionCard — клавиатура вкладок (APG Tabs)', () => {
  it('оставляет в порядке Tab одну вкладку, остальные достигаются стрелками', async () => {
    stubCardApi();
    await renderCard(ALL_PERMISSIONS, true);
    const tabs = within(
      screen.getByRole('tablist', { name: 'Разделы карточки игрока' }),
    ).getAllByRole('tab');
    const first = tabs[0] as HTMLElement;
    const second = tabs[1] as HTMLElement;
    const history = tabs[tabs.length - 1] as HTMLElement;
    expect(history).toHaveAccessibleName('История');

    expect(tabs.filter((tab) => tab.getAttribute('tabindex') === '0')).toEqual([history]);
    expect(history).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(history, { key: 'ArrowRight' });
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(first).toHaveAttribute('tabindex', '0');
    expect(history).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(second).toHaveFocus();

    fireEvent.keyDown(second, { key: 'ArrowLeft' });
    expect(first).toHaveFocus();

    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(history).toHaveFocus();

    fireEvent.keyDown(history, { key: 'Home' });
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(first, { key: 'End' });
    expect(history).toHaveFocus();
    expect(history).toHaveAttribute('aria-selected', 'true');
  });
});

describe('PlayerActionCard — боевые вкладки и combat_view (#157)', () => {
  const COMBAT_TAB_NAMES = ['Фраги', 'Смерти', 'Тимкиллы'];

  it('без флага combat_view не показывает боевые вкладки и не шлёт их запросы', async () => {
    const fetchMock = stubCardApi();
    await renderCard(ALL_PERMISSIONS, false);
    for (const name of COMBAT_TAB_NAMES) {
      expect(screen.queryByRole('tab', { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('tab', { name: 'История' })).toBeInTheDocument();
    expect(urlsOf(fetchMock).some((url) => url.includes('/combat?'))).toBe(false);
  });

  it('с флагом combat_view показывает три вкладки и грузит их', async () => {
    const fetchMock = stubCardApi();
    await renderCard(ALL_PERMISSIONS, true);
    for (const name of COMBAT_TAB_NAMES) {
      expect(screen.getByRole('tab', { name })).toBeInTheDocument();
    }
    await waitFor(() =>
      expect(urlsOf(fetchMock).filter((url) => url.includes('/combat?'))).toHaveLength(1),
    );
  });
});

describe('PlayerActionCard — разбан', () => {
  function banRoute(): [string, Route] {
    return ['active=true', () => json({ items: [ACTIVE_BAN], next_cursor: null })];
  }

  it('ищет действующий бан через GET /bans?player_id=&active=true', async () => {
    const fetchMock = stubCardApi([banRoute()]);
    await renderCard();
    expect(urlsOf(fetchMock)).toContain(
      `/api/v1/bans?player_id=${encodeURIComponent(PLAYER_ID)}&active=true&limit=20`,
    );
    expect(await screen.findByRole('button', { name: 'Разбанить' })).toBeInTheDocument();
  });

  it('кнопка «Разбанить» требует mod:unban', async () => {
    stubCardApi([banRoute()]);
    await renderCard(['player:view']);
    await screen.findByText(/Забанен на этом сервере/);
    expect(screen.queryByRole('button', { name: 'Разбанить' })).not.toBeInTheDocument();
  });

  it('после разбана перечитывает бан и историю, а второй действующий бан остаётся', async () => {
    let unbanned = false;
    const secondBan = { ...ACTIVE_BAN, id: 2, reason: 'второй', server_id: null };
    const fetchMock = stubCardApi([
      [
        '/api/v1/bans/1',
        () => {
          unbanned = true;
          return json({ ...ACTIVE_BAN, revoked_at: '2026-07-02T10:00:00.000Z' });
        },
      ],
      [
        'active=true',
        () => json({ items: unbanned ? [secondBan] : [ACTIVE_BAN, secondBan], next_cursor: null }),
      ],
    ]);
    await renderCard();

    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'ошибка' } });
    const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(dialog).getByText('Разбанить'));
    });

    await waitFor(() => expect(unbanned).toBe(true));
    const banLookups = urlsOf(fetchMock).filter((url) => url.includes('active=true'));
    expect(banLookups.length).toBeGreaterThanOrEqual(2);
    const historyLookups = urlsOf(fetchMock).filter((url) =>
      url.includes('/moderation-actions?limit=50'),
    );
    expect(historyLookups.length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText('второй')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Разбанить' })).toBeInTheDocument();
  });

  it('отказ API показывает русский текст, а не сырой ответ', async () => {
    stubCardApi([
      banRoute(),
      [
        '/api/v1/bans/1',
        () => json({ code: 'forbidden', message: 'x', details: null, request_id: 'r' }, 403),
      ],
    ]);
    await renderCard();

    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'ошибка' } });
    const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(dialog).getByText('Разбанить'));
    });

    expect(await screen.findByText('Недостаточно прав для разбана.')).toBeInTheDocument();
    expect(screen.queryByText(/API \/api/)).not.toBeInTheDocument();
  });

  it('шлёт DELETE /bans/{id} только с причиной', async () => {
    const fetchMock = stubCardApi([banRoute(), ['/api/v1/bans/1', () => json(ACTIVE_BAN)]]);
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'ошибка' } });
    const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(dialog).getByText('Разбанить'));
    });
    const call = fetchMock.mock.calls.find(([input]) => String(input).includes('/api/v1/bans/1'));
    expect(call?.[1]?.method).toBe('DELETE');
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ reason: 'ошибка' });
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('сбой проверки банов не выглядит как «игрок не забанен»', async () => {
    stubCardApi([['active=true', () => json({ error: 'boom' }, 500)]]);
    await renderCard();
    expect(await screen.findByText('Не удалось проверить действующие баны')).toBeInTheDocument();
  });
});

describe('PlayerActionCard — состояние принадлежит игроку', () => {
  const OTHER: RosterPlayer = {
    ...PLAYER,
    player_id: '019e2000-0000-7000-8000-0000000000bb',
    eos_id: 'eos-other',
    name: 'Other',
  };

  function cardFor(player: RosterPlayer) {
    return (
      <PlayerActionCard
        player={player}
        serverId={SERVER_ID}
        canChat={false}
        abilities={ABILITIES}
        panelPermissions={ALL_PERMISSIONS}
        onClose={() => {}}
        onQuickAction={() => {}}
        onMessage={() => {}}
      />
    );
  }

  const banRoute: [string, Route] = [
    'active=true',
    () => json({ items: [ACTIVE_BAN], next_cursor: null }),
  ];

  it('regression: the unban reason and dialog do not leak to the next player', async () => {
    stubCardApi([banRoute]);
    const { rerender } = await renderCard();

    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'ошибка' } });
    const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
    expect(dialog).toHaveAttribute('open');

    rerender(cardFor(OTHER));
    await act(async () => {});

    expect(screen.getByLabelText('Причина разбана').closest('dialog')).not.toHaveAttribute('open');
    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    expect(screen.getByLabelText('Причина разбана')).toHaveValue('');
  });

  it('regression: the selected tab and chart range reset for the next player', async () => {
    stubCardApi();
    const { rerender } = await renderCard();
    fireEvent.click(screen.getByRole('tab', { name: /заходы/i }));
    fireEvent.click(screen.getByRole('tab', { name: '90д' }));

    rerender(cardFor(OTHER));
    await act(async () => {});

    expect(screen.getByRole('tab', { name: /история/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '30д' })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps the typed reason when the same player arrives again with fresh roster data', async () => {
    stubCardApi([banRoute]);
    const { rerender } = await renderCard();

    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'ошибка' } });

    rerender(cardFor({ ...PLAYER, team_id: 2, squad_id: 1 }));
    await act(async () => {});

    expect(screen.getByLabelText('Причина разбана')).toHaveValue('ошибка');
    expect(screen.getByText(/Команда 2 · Отряд 1/)).toBeInTheDocument();
  });

  it('carries the team and squad currently shown when the roster moves the player', async () => {
    stubCardApi();
    const onSquadAction = vi.fn();
    const { rerender } = await renderCard(ALL_PERMISSIONS, false, {
      canSquadActions: true,
      onSquadAction,
    });

    rerender(
      <PlayerActionCard
        player={{ ...PLAYER, team_id: 2, squad_id: 1 }}
        serverId={SERVER_ID}
        canChat={false}
        canSquadActions
        onSquadAction={onSquadAction}
        abilities={ABILITIES}
        panelPermissions={ALL_PERMISSIONS}
        onClose={() => {}}
        onQuickAction={() => {}}
        onMessage={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /перекинуть в другую команду/i }));

    expect(onSquadAction).toHaveBeenCalledWith({
      kind: 'team-change',
      serverId: SERVER_ID,
      player: { eosId: 'eos-leader', name: 'Leader', teamId: 2 },
    });
  });
});

describe('PlayerActionCard — вкладка «История»', () => {
  const page = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: from + index,
      kind: 'warn',
      server_id: SERVER_ID,
      target_player_id: 42,
      ban_id: null,
      rule_code: null,
      text: `причина ${from + index}`,
      via_api_key: false,
      created_by_player_id: null,
      created_by_service_account_id: null,
      result: 'ok',
      reverted_at: null,
      reverted_by_player_id: null,
      reverted_by_service_account_id: null,
      revert_reason: null,
      created_at: '2026-07-01T10:00:00.000Z',
    }));

  it('подгружает более ранние записи по next_cursor', async () => {
    const fetchMock = stubCardApi([
      [
        '/moderation-actions?limit=50',
        (url) =>
          url.includes('cursor=c%3D49')
            ? json({ items: page(50, 3), next_cursor: null })
            : json({ items: page(0, 50), next_cursor: 'c=49' }),
      ],
    ]);
    await renderCard();

    const more = await screen.findByText('Показать более ранние');
    await act(async () => {
      fireEvent.click(more);
    });

    expect(await screen.findByText(/причина 52/)).toBeInTheDocument();
    expect(urlsOf(fetchMock).some((url) => url.includes('limit=50&cursor=c%3D49'))).toBe(true);
    expect(screen.queryByText('Показать более ранние')).not.toBeInTheDocument();
  });

  it('не предлагает подгрузку без next_cursor', async () => {
    stubCardApi([
      ['/moderation-actions?limit=50', () => json({ items: page(0, 3), next_cursor: null })],
    ]);
    await renderCard();
    await screen.findByText(/причина 2/);
    expect(screen.queryByText('Показать более ранние')).not.toBeInTheDocument();
  });
});

describe('PlayerActionCard — метки', () => {
  async function openMarks() {
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: /Метки/ }));
    });
  }

  it('сбой загрузки типов меток не подменяется «Все доступные метки уже поставлены»', async () => {
    stubCardApi([['/mark-types', () => json({ error: 'boom' }, 500)]]);
    await renderCard();
    await openMarks();
    expect(await screen.findByText('Не удалось загрузить типы меток.')).toBeInTheDocument();
    expect(screen.queryByText('Все доступные метки уже поставлены.')).not.toBeInTheDocument();
  });

  it('сбой загрузки меток не подменяется «Активных меток нет»', async () => {
    stubCardApi([['/marks?all=true', () => json({ error: 'boom' }, 500)]]);
    await renderCard();
    await openMarks();
    expect(await screen.findByText('Не удалось загрузить метки')).toBeInTheDocument();
    expect(screen.queryByText('Активных меток нет.')).not.toBeInTheDocument();
  });

  it('mark_exists показывается по-русски и обновляет список', async () => {
    const fetchMock = stubCardApi([
      ['/mark-types', () => json({ items: [{ code: 'toxic', title: 'Токсичный', active: true }] })],
      [
        `/api/v1/players/${PLAYER_ID}/marks`,
        (_url, init) =>
          init?.method === 'POST'
            ? json({ code: 'mark_exists', message: 'exists', details: null, request_id: 'r1' }, 409)
            : undefined,
      ],
    ]);
    await renderCard();
    await openMarks();

    fireEvent.click(await screen.findByRole('button', { name: 'Токсичный' }));
    const marksLoadsBefore = urlsOf(fetchMock).filter((url) => url.includes('/marks?')).length;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Поставить' }));
    });

    expect(await screen.findByText('Такая метка уже стоит — список обновлён.')).toBeInTheDocument();
    await waitFor(() =>
      expect(urlsOf(fetchMock).filter((url) => url.includes('/marks?')).length).toBeGreaterThan(
        marksLoadsBefore,
      ),
    );
  });
});

describe('prefetchPlayerCard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  function prefetchedUrls(fetchMock: ReturnType<typeof stubCardApi>) {
    return urlsOf(fetchMock);
  }

  it('без прав ничего не запрашивает', async () => {
    const fetchMock = stubCardApi();
    prefetchPlayerCard('p-no-rights', []);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('запрашивает только разрешённые разделы и не трогает боевые вкладки', async () => {
    const fetchMock = stubCardApi();
    prefetchPlayerCard('p-view', ['player:view']);
    await vi.advanceTimersByTimeAsync(500);
    const urls = prefetchedUrls(fetchMock);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.some((url) => url.includes('/chat?'))).toBe(false);
    expect(urls.some((url) => url.includes('/combat?'))).toBe(false);
    expect(urls.some((url) => url.includes('range=7'))).toBe(false);
    expect(urls).toContain(presenceDailyPath('p-view', 30, Date.now()));
  });

  it('чат прогревается только с events:view', async () => {
    const fetchMock = stubCardApi();
    prefetchPlayerCard('p-chat', ['events:view']);
    await vi.advanceTimersByTimeAsync(500);
    expect(prefetchedUrls(fetchMock)).toEqual(['/api/v1/players/p-chat/chat?limit=50']);
  });

  it('пролёт курсора по нескольким именам прогревает только последнего игрока', async () => {
    const fetchMock = stubCardApi();
    prefetchPlayerCard('p-first', ['player:view']);
    prefetchPlayerCard('p-second', ['player:view']);
    await vi.advanceTimersByTimeAsync(500);
    const urls = prefetchedUrls(fetchMock);
    expect(urls.some((url) => url.includes('p-first'))).toBe(false);
    expect(urls.some((url) => url.includes('p-second'))).toBe(true);
  });

  it('упавший путь не повторяется на каждом наведении', async () => {
    const fetchMock = stubCardApi([['/chat?', () => json({ error: 'forbidden' }, 403)]]);
    const chatCalls = () =>
      urlsOf(fetchMock).filter((url) => url.includes('/players/p-denied/chat?')).length;

    prefetchPlayerCard('p-denied', ['events:view']);
    await vi.advanceTimersByTimeAsync(500);
    expect(chatCalls()).toBe(1);

    prefetchPlayerCard('p-denied', ['events:view']);
    await vi.advanceTimersByTimeAsync(500);
    expect(chatCalls()).toBe(1);

    await vi.advanceTimersByTimeAsync(61_000);
    prefetchPlayerCard('p-denied', ['events:view']);
    await vi.advanceTimersByTimeAsync(500);
    expect(chatCalls()).toBe(2);
  });
});

describe('PlayerActionCard — действия со составом', () => {
  it('не показывает перенос и выход из отряда без права forceteamchange', async () => {
    stubCardApi();
    await renderCard();

    expect(screen.queryByRole('button', { name: /перекинуть в другую команду/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /убрать из отряда/i })).toBeNull();
  });

  it('с правом отдаёт команду и отряд игрока, показанные на карточке', async () => {
    stubCardApi();
    const onSquadAction = vi.fn();
    await renderCard(ALL_PERMISSIONS, false, { canSquadActions: true, onSquadAction });

    fireEvent.click(screen.getByRole('button', { name: /перекинуть в другую команду/i }));
    fireEvent.click(screen.getByRole('button', { name: /убрать из отряда/i }));

    expect(onSquadAction.mock.calls.map(([request]) => request)).toEqual([
      {
        kind: 'team-change',
        serverId: SERVER_ID,
        player: { eosId: 'eos-leader', name: 'Leader', teamId: 1 },
      },
      {
        kind: 'remove-from-squad',
        serverId: SERVER_ID,
        player: { eosId: 'eos-leader', name: 'Leader', teamId: 1, squadId: 2 },
      },
    ]);
  });

  it('не предлагает убрать из отряда игрока без отряда', async () => {
    stubCardApi();
    await renderCard(ALL_PERMISSIONS, false, {
      canSquadActions: true,
      onSquadAction: () => {},
      player: { ...PLAYER, squad_id: null },
    });

    expect(screen.getByRole('button', { name: /перекинуть в другую команду/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /убрать из отряда/i })).toBeNull();
  });
});
