// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDateTimeRu } from '@/lib/format';
import { json } from '@/test-support';
import { formatKd } from './player-card-helpers';
import {
  ACTIVE_BAN,
  PLAYER,
  PLAYER_ID,
  PROFILE,
  playerRoute,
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
  it('показывает аватар, клан, роль панели, командира и время на сервере', async () => {
    stubApi([
      profileRoute({
        player: PROFILE,
        clan: { name: 'Clan Name', tags: ['CLN'] },
        locations: [{ country_code: 'DE', country_name: null }],
      }),
    ]);
    await renderCard({
      player: {
        ...PLAYER,
        is_leader: true,
        panel_role: { name: 'Админ', color: '#ff0000' },
        first_seen_at: new Date(Date.now() - 3_600_000).toISOString(),
      },
    });

    expect(screen.getByAltText('Leader')).toHaveAttribute('src', PROFILE.avatar_url);
    expect(screen.getByText('[CLN]')).toBeInTheDocument();
    expect(screen.getByText('Админ')).toBeInTheDocument();
    expect(screen.getByText(/командир/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Командир отряда' })).toBeInTheDocument();
    expect(screen.getByText(/на сервере/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Профиль' })).toHaveAttribute(
      'href',
      `/all-players/${PLAYER_ID}`,
    );
    expect(screen.getByText('Steam ID').nextElementSibling).toHaveTextContent(PROFILE.steam_id64);
    expect(screen.getByText('VAC').nextElementSibling).toHaveTextContent('да ×2');
    expect(screen.getByText('Локация').nextElementSibling).toHaveTextContent('DE');
    expect(screen.getByText('Первый заход').nextElementSibling).toHaveTextContent(
      formatDateTimeRu(PROFILE.first_seen_at),
    );
    expect(screen.getByText('Онлайн').closest('div')).toHaveTextContent('2ч 5м');
    expect(screen.getByText('Часы в Steam').closest('div')).toHaveTextContent('10ч');
  });

  it('привязанный Discord, прайм-тайм и название страны', async () => {
    stubApi([
      profileRoute({
        player: { ...PROFILE, vac_ban_count: 0, steam_playtime_minutes: 0 },
        locations: [{ country_code: 'DE', country_name: 'Германия' }],
      }),
      playerRoute(`/api/v1/players/${PLAYER_ID}/discord`, { linked: true, discord_username: null }),
      playerRoute(`/api/v1/players/${PLAYER_ID}/primetime`, { primetime: { label: 'вечер' } }),
    ]);
    await renderCard();

    expect(screen.getByText('VAC').nextElementSibling).toHaveTextContent(/^да$/);
    expect(screen.getByText('Discord').nextElementSibling).toHaveTextContent('привязан');
    expect(screen.getByText('Прайм-тайм').nextElementSibling).toHaveTextContent('вечер');
    expect(screen.getByText('Локация').nextElementSibling).toHaveTextContent('Германия');
    expect(screen.getByText('Часы в Steam').closest('div')).toHaveTextContent('—');
  });

  it('VAC «нет» и непривязанный Discord; иконка кита вместо аватара', async () => {
    stubApi([
      profileRoute({ player: { ...PROFILE, avatar_url: null, vac_banned: false } }),
      playerRoute(`/api/v1/players/${PLAYER_ID}/discord`, {
        linked: false,
        discord_username: null,
      }),
    ]);
    await renderCard({ player: { ...PLAYER, role: 'USA_Medic_01' } });

    expect(screen.getByText('VAC').nextElementSibling).toHaveTextContent('нет');
    expect(screen.getByText('Discord').nextElementSibling).toHaveTextContent('нет');
    expect(screen.getByAltText('Medic')).toHaveAttribute('src', '/kits/medic.png');
  });

  it('боевая сводка: K/D, тимкиллы красным и иконка кита в плитке', async () => {
    const skill = { kills: 10, deaths: 4, teamkills: 3, revives: 0, kd: 2.5, matches: 7 };
    stubApi([playerRoute(`/api/v1/players/${PLAYER_ID}/dossier`, { skill })]);
    await renderCard({ player: { ...PLAYER, role: 'USA_Medic_01' } });

    expect(screen.getByText('K/D').closest('div')).toHaveTextContent(formatKd(2.5, 4));
    expect(screen.getByText('ТК').previousElementSibling).toHaveClass('text-crit');
    expect(screen.getByText('Матчи').closest('div')).toHaveTextContent('7');
    expect(screen.getAllByAltText('Medic')).toHaveLength(2);
  });

  it('кит без иконки показывается текстом в плитке и значком пользователя в шапке', async () => {
    const skill = { kills: 1, deaths: 1, teamkills: 0, revives: 0, kd: 1, matches: 1 };
    stubApi([playerRoute(`/api/v1/players/${PLAYER_ID}/dossier`, { skill })]);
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
    fireEvent.click(screen.getByRole('button', { name: 'Забанить по нику' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сообщение' }));

    expect(onQuickAction.mock.calls.map(([request]) => request)).toEqual([
      { action: 'warn', target },
      { action: 'kick', target },
      { action: 'ban', target },
      { action: 'ban', target, banSubject: 'nick' },
    ]);
    expect(onMessage).toHaveBeenCalledWith(PLAYER);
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
