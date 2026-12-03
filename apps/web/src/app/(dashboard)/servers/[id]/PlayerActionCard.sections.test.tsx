// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDateTimeRu } from '@/lib/format';
import { json } from '@/test-support';
import { formatKd } from './player-card-helpers';
import {
  ACTIVE_BAN,
  DOSSIER,
  dossierRoute,
  PLAYER,
  PLAYER_ID,
  PROFILE,
  profileRoute,
  type Route,
  renderCard,
  stubApi,
  urlsOf,
} from './player-card-test-support';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PlayerActionCard — шапка и досье', () => {
  it('показывает аватар, роль панели, командира и время на сервере', async () => {
    stubApi([profileRoute(), dossierRoute()]);
    await renderCard({
      player: {
        ...PLAYER,
        is_leader: true,
        panel_role: { name: 'Админ', color: '#ff0000' },
        first_seen_at: new Date(Date.now() - 3_600_000).toISOString(),
      },
    });

    expect(await screen.findByAltText('Leader')).toHaveAttribute('src', DOSSIER.steam.avatar_url);
    expect(screen.getByText('Админ')).toBeInTheDocument();
    expect(screen.getByText(/командир/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Командир отряда' })).toBeInTheDocument();
    expect(screen.getByText(/на сервере/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Профиль' })).not.toBeInTheDocument();
    expect(screen.getByText('Steam ID').nextElementSibling).toHaveTextContent(PROFILE.steam_id);
    expect(screen.getByText('EOS').nextElementSibling).toHaveTextContent('eos-leader');
    expect(screen.getByText('VAC').nextElementSibling).toHaveTextContent('да ×2');
    expect(screen.getByText('Первый заход').nextElementSibling).toHaveTextContent(
      formatDateTimeRu(PROFILE.first_seen_at),
    );
    expect(screen.getByText('Последний заход').nextElementSibling).toHaveTextContent(
      formatDateTimeRu(PROFILE.last_seen_at),
    );
    expect(screen.getByText('Онлайн').closest('div')).toHaveTextContent('2ч 5м');
    expect(screen.getByText('Часы в Steam').closest('div')).toHaveTextContent('10ч');
    expect(screen.getByText('Матчи').closest('div')).toHaveTextContent('3');
  });

  it('не рисует строки, которых нет в бэкенде: Discord, локация, прайм-тайм', async () => {
    stubApi([profileRoute(), dossierRoute()]);
    await renderCard();

    expect(screen.getByText('VAC')).toBeInTheDocument();
    for (const label of ['Discord', 'Локация', 'Прайм-тайм']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
  });

  it('без Steam-профиля даёт ID и даты из PlayerProfile, а VAC и часы Steam — прочерком', async () => {
    stubApi([profileRoute(), dossierRoute({ ...DOSSIER, steam: null })]);
    await renderCard();

    expect(screen.getByText('Steam ID').nextElementSibling).toHaveTextContent(PROFILE.steam_id);
    expect(screen.getByText('VAC').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('Часы в Steam').closest('div')).toHaveTextContent('—');
    expect(screen.getByText('Онлайн').closest('div')).toHaveTextContent('2ч 5м');
  });

  it('VAC «нет»; иконка кита вместо аватара', async () => {
    stubApi([
      profileRoute(),
      dossierRoute({ ...DOSSIER, steam: { ...DOSSIER.steam, vac_bans: 0, avatar_url: '' } }),
    ]);
    await renderCard({ player: { ...PLAYER, role: 'USA_Medic_01' } });

    expect(screen.getByText('VAC').nextElementSibling).toHaveTextContent('нет');
    expect(screen.getAllByAltText('Medic')[0]).toHaveAttribute('src', '/kits/medic.png');
  });

  it('боевая сводка: K/D, тимкиллы красным и иконка кита в плитке', async () => {
    const combat = { matches: 7, kills: 10, deaths: 4, teamkills: 3, kd: 2.5 };
    stubApi([dossierRoute({ ...DOSSIER, steam: null, combat })]);
    await renderCard({ player: { ...PLAYER, role: 'USA_Medic_01' } });

    expect(screen.getByText('K/D').closest('div')).toHaveTextContent(formatKd(2.5, 4));
    expect(screen.getByText('ТК').previousElementSibling).toHaveClass('text-crit');
    expect(screen.getByText('Матчи').closest('div')).toHaveTextContent('7');
    expect(screen.getAllByAltText('Medic')).toHaveLength(2);
  });

  it('кит без иконки показывается текстом в плитке и значком пользователя в шапке', async () => {
    const combat = { matches: 1, kills: 1, deaths: 1, teamkills: 0, kd: 1 };
    stubApi([dossierRoute({ ...DOSSIER, combat })]);
    await renderCard({ player: { ...PLAYER, role: 'USA_Zzzz_01' } });

    expect(screen.getByText('Zzzz', { selector: 'dt' }).previousElementSibling).toHaveTextContent(
      'Zzzz',
    );
    expect(screen.queryByRole('img', { name: 'Zzzz' })).not.toBeInTheDocument();
    expect(screen.getByText('ТК').previousElementSibling).toHaveClass('text-ink');
  });

  it('читаемая подсказка дня на графике показывает буст', async () => {
    const day = new Date().toISOString().slice(0, 10);
    stubApi([
      [
        '/presence/daily',
        () => json({ series: [{ day, online_seconds: 7200, boost_seconds: 3600 }] }),
      ],
    ]);
    await renderCard();

    const chart = screen.getByRole('slider', { name: /график ежедневной активности за 30 дней/i });
    chart.focus();
    fireEvent.keyDown(chart, { key: 'End' });
    expect(screen.getByRole('tooltip')).toHaveTextContent('буст 1ч');
  });
});

describe('PlayerActionCard — действия', () => {
  it('каждая кнопка отдаёт выше своё действие и игрока', async () => {
    stubApi();
    const onQuickAction = vi.fn();
    const onMessage = vi.fn();
    await renderCard({ canChat: true, onQuickAction, onMessage });

    const target = { playerId: PLAYER_ID, name: 'Leader' };
    fireEvent.click(screen.getByRole('button', { name: 'Предупредить' }));
    fireEvent.click(screen.getByRole('button', { name: 'Кикнуть' }));
    fireEvent.click(screen.getByRole('button', { name: 'Забанить' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сообщение' }));

    expect(onQuickAction.mock.calls.map(([request]) => request)).toEqual([
      { action: 'warn', target },
      { action: 'kick', target },
      { action: 'ban', target },
    ]);
    expect(onMessage).toHaveBeenCalledWith(PLAYER);

    // Бан ника — правило `/banned-names`, а не бан игрока: открывает форму правила с ником.
    fireEvent.click(screen.getByRole('button', { name: 'Забанить по нику' }));
    expect(await screen.findByDisplayValue('Leader')).toBeInTheDocument();
    expect(onQuickAction).toHaveBeenCalledTimes(3);
  });

  it('без прав на действия объясняет, что делать нечего', async () => {
    stubApi();
    await renderCard({ abilities: { warn: false, kick: false, ban: false }, permissions: [] });
    expect(screen.getByText('Нет доступных действий')).toBeInTheDocument();
    expect(screen.getByText('У вашей роли нет прав на действия с игроками.')).toBeInTheDocument();
  });

  it('игрок без профиля панели: действий и вкладок нет', async () => {
    const fetchMock = stubApi();
    await renderCard({ player: { ...PLAYER, player_id: null } });
    expect(screen.getByText('Действия недоступны')).toBeInTheDocument();
    expect(screen.getByText('Игрок ещё не сопоставлен с профилем панели.')).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'Разделы карточки игрока' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Профиль' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('PlayerActionCard — баны и разбан', () => {
  const banRoute: [string, Route] = ['active_bans=true', () => json({ actions: [ACTIVE_BAN] })];

  it('бан без сервера и причины показывается плашкой с запасным текстом', async () => {
    stubApi([
      [
        'active_bans=true',
        () => json({ actions: [{ ...ACTIVE_BAN, server: null, reason: null }] }),
      ],
    ]);
    await renderCard();
    expect(await screen.findByText('Забанен')).toBeInTheDocument();
    expect(screen.getByText('Причина не указана.')).toBeInTheDocument();
  });

  it('проверку банов можно повторить после сбоя', async () => {
    const fetchMock = stubApi([['active_bans=true', () => json({ error: 'boom' }, 500)]]);
    await renderCard();
    const lookups = () => urlsOf(fetchMock).filter((url) => url.includes('active_bans=true'));
    const before = lookups().length;

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
    });
    expect(lookups().length).toBeGreaterThan(before);
  });

  it('разбан без причины не уходит на сервер, диалог закрывается кнопкой «Отмена»', async () => {
    const fetchMock = stubApi([banRoute]);
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;

    await act(async () => {
      fireEvent.click(within(dialog).getByText('Разбанить'));
    });
    expect(
      within(dialog).getByText('Укажите причину разбана — она попадёт в журнал.'),
    ).toBeInTheDocument();
    expect(urlsOf(fetchMock).some((url) => url.includes('/revert'))).toBe(false);

    fireEvent.click(within(dialog).getByText('Отмена'));
    await waitFor(() => expect((dialog as HTMLDialogElement).open).toBe(false));
  });

  it('предупреждение после разбана скрывается крестиком', async () => {
    stubApi([banRoute, ['/revert', () => json({ unbanned_in_game: false, removed_lines: 1 })]]);
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
    fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'ошибка' } });
    const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(dialog).getByText('Разбанить'));
    });

    const notice = 'Бан снят в панели, игра применит это при старте матча';
    await screen.findByText(notice);
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть предупреждение' }));
    expect(screen.queryByText(notice)).not.toBeInTheDocument();
  });
});
