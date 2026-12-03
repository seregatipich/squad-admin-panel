// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MarkTypeView, MarkView } from '@/lib/marks';
import { json } from '@/test-support';
import {
  PLAYER_ID,
  type Route,
  renderCard,
  stubApi as stubRoutes,
  urlsOf,
} from './player-card-test-support';

/** Типы меток стенда: `aimbot` — читерский (crit), `griefing` — поведение (warn), остальные неизвестны словарю. */
const TYPES: MarkTypeView[] = [
  { code: 'aimbot', title: 'Токсик', active: true },
  { code: 'griefing', title: 'Спорный', active: true },
  { code: 'newbie', title: 'Новичок', active: true },
  { code: 'cheat_q', title: 'Читер?', active: true },
  { code: 'hidden', title: 'Скрытый', active: true },
  { code: 'old', title: 'Старая', active: true },
];

function markOf(id: number, code: string, over: Partial<MarkView> = {}): MarkView {
  return {
    id,
    player_id: Number(PLAYER_ID) || 1,
    mark_type: code,
    comment: null,
    created_by_player_id: 2,
    created_by_service_account_id: null,
    created_at: '2026-07-01T10:00:00.000Z',
    removed_at: null,
    removed_by_player_id: null,
    removed_by_service_account_id: null,
    remove_reason: null,
    ...over,
  };
}

const MARK_TYPE: MarkTypeView = { code: 'toxic', title: 'Токсичный', active: true };

/** Маршруты теста раньше общего `/mark-types` стенда: тест может подменить типы. */
function stubApi(routes: Array<[string, Route]> = []) {
  return stubRoutes([...routes, ['/mark-types', () => json({ items: TYPES })]]);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PlayerActionCard — метки', () => {
  const ACTIVE = [
    markOf(1, 'aimbot', { comment: 'грубит' }),
    markOf(2, 'griefing'),
    markOf(3, 'newbie'),
    markOf(4, 'cheat_q'),
    markOf(5, 'hidden'),
  ];
  const CLEARED = markOf(6, 'old', {
    comment: 'раньше',
    removed_by_player_id: 3,
    removed_at: '2026-07-02T10:00:00.000Z',
    remove_reason: 'ошибка',
  });
  const marksRoute = (items: MarkView[]): [string, Route] => [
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

    // Тон — из локального словаря по коду; подпись — из `/mark-types`, подсказка — комментарий.
    const sev3 = await screen.findByTitle('грубит');
    expect(sev3).toHaveClass('text-crit-ink');
    expect(await screen.findByTitle('Спорный')).toHaveClass('text-warn-ink');
    expect(screen.getByTitle('Новичок')).toHaveClass('text-ink-2');
    expect(screen.queryByTitle('Скрытый')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '+1' }));
    expect(screen.getByRole('tab', { name: /Метки/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Метки/ })).toHaveTextContent('5');

    fireEvent.click(screen.getByRole('tab', { name: /История/ }));
    fireEvent.click(sev3);
    expect(screen.getByRole('tab', { name: /Метки/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('автор метки и снятия — ник со ссылкой из GET /players/{id}, сервис — «Сервис»', async () => {
    const fetchMock = stubApi([
      marksRoute([
        markOf(11, 'aimbot', { created_by_player_id: 902 }),
        markOf(12, 'griefing', {
          created_by_player_id: null,
          created_by_service_account_id: 'svc',
        }),
        markOf(13, 'old', {
          created_by_player_id: 902,
          removed_by_player_id: 903,
          removed_at: '2026-07-02T10:00:00.000Z',
        }),
      ]),
      [
        '/api/v1/players/90',
        (url) =>
          url.endsWith('/players/902')
            ? json({ id: 902, last_name: 'Kot_31' })
            : url.endsWith('/players/903')
              ? json({ id: 903, last_name: 'Major' })
              : undefined,
      ],
    ]);
    await renderCard();
    const panel = await openMarks();

    fireEvent.click(within(panel).getByRole('button', { name: /Токсик/ }));
    fireEvent.click(within(panel).getByRole('button', { name: /Спорный/ }));
    expect(await within(panel).findAllByRole('link', { name: 'Kot_31' })).not.toHaveLength(0);
    expect(within(panel).getAllByRole('link', { name: 'Kot_31' })[0]).toHaveAttribute(
      'href',
      '/all-players/902',
    );
    expect(within(panel).getByText(/^Сервис ·/)).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'Major' })).toHaveAttribute(
      'href',
      '/all-players/903',
    );
    const lookups = urlsOf(fetchMock).filter((url) => /\/players\/90[23]$/.test(url));
    expect(new Set(lookups).size).toBe(lookups.length);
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
    fireEvent.click(toggle);
    expect(within(panel).queryByText('грубит')).not.toBeInTheDocument();

    expect(within(panel).getByText('Снятые метки (1)')).toBeInTheDocument();
    expect(within(panel).getByText(/снята ·/)).toBeInTheDocument();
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
      [`/marks/1`, (_url, init) => (init?.method === 'DELETE' ? json({ ok: true }) : undefined)],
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
    expect(String(deletion?.[0])).toBe(`/api/v1/players/${PLAYER_ID}/marks/1`);
    expect(JSON.parse(String(deletion?.[1]?.body))).toEqual({ reason: 'прощён' });
    await waitFor(() => expect((dialog as HTMLDialogElement).open).toBe(false));
  });

  it('отказ «уже снята» показывается по-русски и закрывает диалог', async () => {
    stubApi([
      marksRoute(ACTIVE),
      [
        `/marks/1`,
        () => json({ code: 'not_found', message: 'gone', details: null, request_id: 'r1' }, 404),
      ],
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
      await within(panel).findByText('Метка уже снята или игрок не найден — список обновлён.'),
    ).toBeInTheDocument();
    expect((dialog as HTMLDialogElement).open).toBe(false);
  });

  it('другой отказ при снятии оставляет диалог, «Отмена» его закрывает', async () => {
    stubApi([marksRoute(ACTIVE), [`/marks/1`, () => json({ error: 'forbidden' }, 403)]]);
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
      [
        '/mark-types',
        () => json({ items: [MARK_TYPE, { code: 'gone', title: 'Устаревший', active: false }] }),
      ],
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
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ mark_type: 'toxic', comment: 'повод' });
    await waitFor(() => expect(screen.getByLabelText('Комментарий к метке')).toHaveValue(''));
    expect(within(panel).getByText('Активных меток нет.')).toBeInTheDocument();
  });

  it('типы меток можно перезагрузить после сбоя', async () => {
    const fetchMock = stubApi([
      ['/mark-types', () => json({ code: 'internal', message: 'boom', details: null }, 500)],
    ]);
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
      marksRoute([markOf(90, 'toxic')]),
      ['/mark-types', () => json({ items: [MARK_TYPE] })],
    ]);
    await renderCard();
    const panel = await openMarks();
    expect(await within(panel).findByText('Все доступные метки уже поставлены.')).toBeTruthy();
  });
});
