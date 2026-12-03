// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlayerMark } from '@/lib/marks';
import { json } from '@/test-support';
import { PLAYER_ID, type Route, renderCard, stubApi, urlsOf } from './player-card-test-support';

function markOf(id: string, label: string, severity: number, over: Partial<PlayerMark> = {}) {
  return {
    id,
    player_id: PLAYER_ID,
    mark_type_id: Number(id.replace('m', '')),
    comment: null,
    created_by: 'u1',
    created_by_name: null,
    created_at: '2026-07-01T10:00:00.000Z',
    cleared_by: null,
    cleared_by_name: null,
    cleared_at: null,
    clear_reason: null,
    active: true,
    mark_type: {
      id: Number(id.replace('m', '')),
      slug: id,
      label_en: label,
      label_ru: label,
      icon: 'flag',
      severity,
    },
    ...over,
  } satisfies PlayerMark;
}

const MARK_TYPE = {
  id: 90,
  slug: 'toxic',
  label_en: 'Toxic',
  label_ru: 'Токсичный',
  icon: 'flag',
  severity: 2,
  is_active: true,
  sort_order: 1,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PlayerActionCard — метки', () => {
  const ACTIVE = [
    markOf('m1', 'Токсик', 3, { comment: 'грубит', created_by_name: 'Вася' }),
    markOf('m2', 'Спорный', 2),
    markOf('m3', 'Новичок', 1),
    markOf('m4', 'Читер?', 1),
    markOf('m5', 'Скрытый', 1),
  ];
  const CLEARED = markOf('m6', 'Старая', 1, {
    active: false,
    comment: 'раньше',
    cleared_by_name: 'Петя',
    cleared_at: '2026-07-02T10:00:00.000Z',
    clear_reason: 'ошибка',
  });
  const marksRoute = (items: PlayerMark[]): [string, Route] => [
    'marks?all=true',
    () => json({ items }),
  ];

  async function openMarks() {
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: /Метки/ }));
    });
    return screen.getByRole('tabpanel', { name: /Метки/ });
  }

  it('значки в шапке окрашены по важности, лишние сворачиваются в «+N» и ведут на вкладку', async () => {
    stubApi([marksRoute([...ACTIVE, CLEARED])]);
    await renderCard();

    const sev3 = await screen.findByTitle('грубит');
    expect(sev3).toHaveClass('border-l-crit');
    expect(screen.getByTitle('Спорный')).toHaveClass('border-l-warn');
    expect(screen.getByTitle('Новичок')).toHaveClass('border-l-accent');
    expect(screen.queryByTitle('Скрытый')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '+1' }));
    expect(screen.getByRole('tab', { name: /Метки/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Метки/ })).toHaveTextContent('5');

    fireEvent.click(screen.getByRole('tab', { name: /История/ }));
    fireEvent.click(sev3);
    expect(screen.getByRole('tab', { name: /Метки/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('карточка метки раскрывается, снятые метки идут в журнал', async () => {
    stubApi([marksRoute([...ACTIVE, CLEARED])]);
    await renderCard();
    const panel = await openMarks();

    const toggle = within(panel).getByRole('button', { name: /Токсик/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(panel).getByText('грубит')).toBeInTheDocument();
    expect(within(panel).getByText(/поставил Вася/)).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(within(panel).queryByText('грубит')).not.toBeInTheDocument();

    expect(within(panel).getByText('Снятые метки (1)')).toBeInTheDocument();
    expect(within(panel).getByText(/снял Петя/)).toBeInTheDocument();
    expect(within(panel).getByText(/«ошибка»/)).toBeInTheDocument();
    expect(within(panel).getByText(/раньше/)).toBeInTheDocument();
  });

  it('без player:set_flags панель только читает', async () => {
    stubApi([marksRoute(ACTIVE)]);
    await renderCard({ permissions: ['player:view'] });
    const panel = await openMarks();
    expect(within(panel).queryByRole('button', { name: 'Снять' })).not.toBeInTheDocument();
    expect(within(panel).queryByText('Поставить метку')).not.toBeInTheDocument();
  });

  it('снятие метки: причина уходит в DELETE, диалог закрывается', async () => {
    const fetchMock = stubApi([
      marksRoute(ACTIVE),
      [`/marks/m1`, (_url, init) => (init?.method === 'DELETE' ? json({ ok: true }) : undefined)],
    ]);
    await renderCard();
    const panel = await openMarks();

    fireEvent.click(within(panel).getAllByRole('button', { name: 'Снять' })[0] as HTMLElement);
    const dialog = screen.getByLabelText('Причина снятия').closest('dialog') as HTMLElement;
    expect(within(dialog).getByText('Снять метку «Токсик»')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Причина снятия'), { target: { value: 'прощён' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Снять метку' }));
    });

    const deletion = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(String(deletion?.[0])).toBe(`/api/v1/players/${PLAYER_ID}/marks/m1`);
    expect(JSON.parse(String(deletion?.[1]?.body))).toEqual({ reason: 'прощён' });
    await waitFor(() => expect((dialog as HTMLDialogElement).open).toBe(false));
  });

  it('отказ «уже снята» показывается по-русски и закрывает диалог', async () => {
    stubApi([
      marksRoute(ACTIVE),
      [`/marks/m1`, () => json({ error: 'mark_already_cleared' }, 409)],
    ]);
    await renderCard();
    const panel = await openMarks();

    fireEvent.click(within(panel).getAllByRole('button', { name: 'Снять' })[0] as HTMLElement);
    const dialog = screen.getByLabelText('Причина снятия').closest('dialog') as HTMLElement;
    fireEvent.change(screen.getByLabelText('Причина снятия'), { target: { value: 'ошибка' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Снять метку' }));
    });

    expect(
      await within(panel).findByText('Метка уже снята — список обновлён.'),
    ).toBeInTheDocument();
    expect((dialog as HTMLDialogElement).open).toBe(false);
  });

  it('другой отказ при снятии оставляет диалог, «Отмена» его закрывает', async () => {
    stubApi([marksRoute(ACTIVE), [`/marks/m1`, () => json({ error: 'forbidden' }, 403)]]);
    await renderCard();
    const panel = await openMarks();

    fireEvent.click(within(panel).getAllByRole('button', { name: 'Снять' })[0] as HTMLElement);
    const dialog = screen.getByLabelText('Причина снятия').closest('dialog') as HTMLElement;
    fireEvent.change(screen.getByLabelText('Причина снятия'), { target: { value: 'ошибка' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Снять метку' }));
    });
    expect(await within(panel).findByText('Недостаточно прав для изменения меток.')).toBeTruthy();
    expect((dialog as HTMLDialogElement).open).toBe(true);

    fireEvent.click(within(dialog).getByText('Отмена'));
    await waitFor(() => expect((dialog as HTMLDialogElement).open).toBe(false));
  });

  it('постановка метки: тип выбирается и снимается, комментарий уходит в POST', async () => {
    const fetchMock = stubApi([
      marksRoute([]),
      ['/mark-types', () => json([MARK_TYPE, { ...MARK_TYPE, id: 91, is_active: false }])],
      [`/marks`, (_url, init) => (init?.method === 'POST' ? json({ ok: true }) : undefined)],
    ]);
    await renderCard();
    const panel = await openMarks();

    const chip = await within(panel).findByRole('button', { name: 'Токсичный' });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(chip);
    fireEvent.change(screen.getByLabelText('Комментарий к метке'), {
      target: { value: ' повод ' },
    });
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Поставить' }));
    });

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ mark_type_id: 90, comment: 'повод' });
    await waitFor(() => expect(screen.getByLabelText('Комментарий к метке')).toHaveValue(''));
    expect(within(panel).getByText('Активных меток нет.')).toBeInTheDocument();
  });

  it('типы меток можно перезагрузить после сбоя', async () => {
    const fetchMock = stubApi([['/mark-types', () => json({ error: 'boom' }, 500)]]);
    await renderCard();
    const panel = await openMarks();
    const loads = () => urlsOf(fetchMock).filter((url) => url.includes('/mark-types')).length;
    const before = loads();

    await act(async () => {
      fireEvent.click(await within(panel).findByRole('button', { name: 'Повторить' }));
    });
    expect(loads()).toBeGreaterThan(before);
  });

  it('когда все типы уже стоят, предлагать нечего', async () => {
    stubApi([
      marksRoute([markOf('m90', 'Токсичный', 2)]),
      ['/mark-types', () => json([MARK_TYPE])],
    ]);
    await renderCard();
    const panel = await openMarks();
    expect(await within(panel).findByText('Все доступные метки уже поставлены.')).toBeTruthy();
  });
});
