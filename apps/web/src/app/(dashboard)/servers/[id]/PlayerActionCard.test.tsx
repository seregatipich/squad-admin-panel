// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import { PlayerActionCard } from './PlayerActionCard';
import { prefetchPlayerCard } from './player-card-prefetch';
import type { RosterPlayer } from './roster-format';

const PLAYER_ID = '019e2000-0000-7000-8000-0000000000aa';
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
  id: 'ban-1',
  action_type: 'ban',
  reason: 'читы',
  created_at: '2026-07-01T10:00:00.000Z',
  reverted_at: null,
  server: { id: SERVER_ID, name: 'Тестовый сервер' },
  author: { kind: 'system', label: 'test' },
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
    if (url.includes('/presence/daily')) {
      return Promise.resolve(json({ series: [], live: { online: true, since: '2026-07-01' } }));
    }
    if (url.includes('active_bans=true')) return Promise.resolve(json({ actions: [] }));
    if (url.includes('/moderation-actions')) return Promise.resolve(json({ actions: [] }));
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
    if (url.includes('/presence')) return Promise.resolve(json({ sessions: [] }));
    if (url.includes('/chat?')) return Promise.resolve(json({ items: [] }));
    if (url.includes('/combat-events')) return Promise.resolve(json({ rows: [] }));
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
  it('просит у API допустимый диапазон 30 и не предлагает недельный', async () => {
    const fetchMock = stubCardApi();
    await renderCard();

    const dailyUrls = urlsOf(fetchMock).filter((url) => url.includes('/presence/daily'));
    expect(dailyUrls).toEqual([`/api/v1/players/${PLAYER_ID}/presence/daily?range=30`]);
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
          json({
            series: [
              {
                day: new Date().toISOString().slice(0, 10),
                online_seconds: 7200,
                boost_seconds: 0,
              },
            ],
            live: { online: false, since: null },
          }),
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
    expect(urlsOf(fetchMock).some((url) => url.includes('/combat-events'))).toBe(false);
  });

  it('с флагом combat_view показывает три вкладки и грузит их', async () => {
    const fetchMock = stubCardApi();
    await renderCard(ALL_PERMISSIONS, true);
    for (const name of COMBAT_TAB_NAMES) {
      expect(screen.getByRole('tab', { name })).toBeInTheDocument();
    }
    await waitFor(() =>
      expect(urlsOf(fetchMock).filter((url) => url.includes('/combat-events'))).toHaveLength(3),
    );
  });
});

describe('PlayerActionCard — разбан', () => {
  function banRoute(): [string, Route] {
    return ['active_bans=true', () => json({ actions: [ACTIVE_BAN] })];
  }

  it('ищет действующий бан отдельным запросом, а не среди 50 последних действий', async () => {
    const fetchMock = stubCardApi([banRoute()]);
    await renderCard();
    expect(urlsOf(fetchMock)).toContain(
      `/api/v1/players/${PLAYER_ID}/moderation-actions?active_bans=true&limit=50`,
    );
    expect(await screen.findByRole('button', { name: 'Разбанить' })).toBeInTheDocument();
  });

  it('кнопка «Разбанить» требует mod:unban', async () => {
    stubCardApi([banRoute()]);
    await renderCard(['player:view']);
    await screen.findByText(/Забанен на «Тестовый сервер»/);
    expect(screen.queryByRole('button', { name: 'Разбанить' })).not.toBeInTheDocument();
  });

  it('после разбана перечитывает бан и историю, а второй действующий бан остаётся', async () => {
    let unbanned = false;
    const secondBan = { ...ACTIVE_BAN, id: 'ban-2', reason: 'второй', server: null };
    const fetchMock = stubCardApi([
      [
        '/revert',
        () => {
          unbanned = true;
          return json({ ok: true });
        },
      ],
      [
        'active_bans=true',
        () => json({ actions: unbanned ? [secondBan] : [ACTIVE_BAN, secondBan] }),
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
    const banLookups = urlsOf(fetchMock).filter((url) => url.includes('active_bans=true'));
    expect(banLookups.length).toBeGreaterThanOrEqual(2);
    const historyLookups = urlsOf(fetchMock).filter(
      (url) => url.includes('/moderation-actions?limit=50') && !url.includes('active_bans'),
    );
    expect(historyLookups.length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText('второй')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Разбанить' })).toBeInTheDocument();
  });

  it('отказ API показывает русский текст, а не сырой ответ', async () => {
    stubCardApi([
      banRoute(),
      ['/revert', () => json({ error: 'forbidden', required: ['ban'] }, 403)],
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

  describe('разбан без строки в Bans.cfg', () => {
    function revertBodies(fetchMock: ReturnType<typeof stubCardApi>): unknown[] {
      return fetchMock.mock.calls
        .filter(([input]) => String(input).includes('/revert'))
        .map(([, init]) => JSON.parse(String(init?.body)));
    }

    async function submitUnban() {
      fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'вручную' } });
      const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
      await act(async () => {
        fireEvent.click(within(dialog).getByText('Разбанить'));
      });
      return dialog;
    }

    it('после отказа просит явное подтверждение и шлёт acknowledge_ledger_only только с ним', async () => {
      let refusals = 0;
      const fetchMock = stubCardApi([
        banRoute(),
        [
          '/revert',
          () => {
            if (refusals++ === 0) return json({ error: 'ban_line_not_found' }, 409);
            return json({ unbanned_in_game: null, ledger_only_reason: 'acknowledged' });
          },
        ],
      ]);
      await renderCard();
      fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));

      // Первая попытка идёт без подтверждения и без флажка в диалоге.
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      const dialog = await submitUnban();
      expect(revertBodies(fetchMock)).toEqual([{ reason: 'вручную' }]);
      expect(await within(dialog).findByText(/нет строки этого игрока/)).toBeInTheDocument();
      const acknowledge = within(dialog).getByRole('checkbox');

      // Без флажка второй запрос не уходит.
      await act(async () => {
        fireEvent.click(within(dialog).getByText('Разбанить'));
      });
      expect(revertBodies(fetchMock)).toHaveLength(1);
      expect(within(dialog).getByText(/Отметьте подтверждение/)).toBeInTheDocument();

      fireEvent.click(acknowledge);
      await act(async () => {
        fireEvent.click(within(dialog).getByText('Разбанить'));
      });
      expect(revertBodies(fetchMock)).toEqual([
        { reason: 'вручную' },
        { reason: 'вручную', acknowledge_ledger_only: true },
      ]);
      await waitFor(() => expect((dialog as HTMLDialogElement).open).toBe(false));
    });

    it('предлагает то же подтверждение для внешнего сервера', async () => {
      stubCardApi([
        banRoute(),
        ['/revert', () => json({ error: 'external_server_unban_unsupported' }, 409)],
      ]);
      await renderCard();
      fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));

      const dialog = await submitUnban();

      expect(await within(dialog).findByText(/внешний сервер/)).toBeInTheDocument();
      expect(within(dialog).getByRole('checkbox')).not.toBeChecked();
    });

    it('другая ошибка флажка не показывает', async () => {
      stubCardApi([banRoute(), ['/revert', () => json({ error: 'bans_cfg_conflict' }, 409)]]);
      await renderCard();
      fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));

      const dialog = await submitUnban();

      expect(
        await within(dialog).findByText(/Файл банов изменяется параллельно/),
      ).toBeInTheDocument();
      expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    });
  });

  it('разбан, который игра могла не применить, не выглядит как обычный успех', async () => {
    stubCardApi([
      banRoute(),
      ['/revert', () => json({ unbanned_in_game: false, removed_lines: 1 })],
    ]);
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'ошибка' } });
    const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(dialog).getByText('Разбанить'));
    });

    expect(
      await screen.findByText('Бан снят в панели, игра применит это при старте матча'),
    ).toBeInTheDocument();
  });

  it('разбан с командой перезагрузки всё равно предупреждает: игра читает файл при старте матча', async () => {
    stubCardApi([
      banRoute(),
      ['/revert', () => json({ unbanned_in_game: true, removed_lines: 1 })],
    ]);
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'ошибка' } });
    const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(dialog).getByText('Разбанить'));
    });

    await waitFor(() => expect((dialog as HTMLDialogElement).open).toBe(false));
    expect(
      await screen.findByText('Бан снят в панели, игра применит это при старте матча'),
    ).toBeInTheDocument();
  });

  it('сбой проверки банов не выглядит как «игрок не забанен»', async () => {
    stubCardApi([['active_bans=true', () => json({ error: 'boom' }, 500)]]);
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

  const banRoute: [string, Route] = ['active_bans=true', () => json({ actions: [ACTIVE_BAN] })];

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
      id: `act-${from + index}`,
      action_type: 'warn',
      reason: `причина ${from + index}`,
      created_at: '2026-07-01T10:00:00.000Z',
      reverted_at: null,
      server: null,
      author: { kind: 'system', label: 'система' },
    }));

  it('подгружает более ранние записи по курсору последней строки', async () => {
    const fetchMock = stubCardApi([
      [
        '/moderation-actions?limit=50',
        (url) =>
          url.includes('cursor=act-49')
            ? json({ actions: page(50, 3) })
            : json({ actions: page(0, 50) }),
      ],
    ]);
    await renderCard();

    const more = await screen.findByText('Показать более ранние');
    await act(async () => {
      fireEvent.click(more);
    });

    expect(await screen.findByText(/причина 52/)).toBeInTheDocument();
    expect(urlsOf(fetchMock).some((url) => url.includes('limit=50&cursor=act-49'))).toBe(true);
    expect(screen.queryByText('Показать более ранние')).not.toBeInTheDocument();
  });

  it('не предлагает подгрузку, когда записей меньше страницы', async () => {
    stubCardApi([['/moderation-actions?limit=50', () => json({ actions: page(0, 3) })]]);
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
    stubCardApi([['/marks?include_cleared=true', () => json({ error: 'boom' }, 500)]]);
    await renderCard();
    await openMarks();
    expect(await screen.findByText('Не удалось загрузить метки')).toBeInTheDocument();
    expect(screen.queryByText('Активных меток нет.')).not.toBeInTheDocument();
  });

  it('mark_already_active показывается по-русски и обновляет список', async () => {
    const markType = {
      id: 5,
      slug: 'toxic',
      label_ru: 'Токсичный',
      icon: 'flag',
      severity: 2,
      is_active: true,
    };
    const fetchMock = stubCardApi([
      ['/mark-types', () => json([markType])],
      [
        `/api/v1/players/${PLAYER_ID}/marks`,
        (_url, init) =>
          init?.method === 'POST' ? json({ error: 'mark_already_active' }, 409) : undefined,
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
    expect(urls.some((url) => url.includes('/combat-events'))).toBe(false);
    expect(urls.some((url) => url.includes('range=7'))).toBe(false);
    expect(urls).toContain('/api/v1/players/p-view/presence/daily?range=30');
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
