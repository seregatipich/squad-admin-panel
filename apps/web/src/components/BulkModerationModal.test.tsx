// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BulkModerationModal, type BulkModerationTarget } from './BulkModerationModal';

const TARGETS: BulkModerationTarget[] = [
  { playerId: '019e2000-0000-7000-8000-0000000000a1', name: 'Alpha' },
  { playerId: '019e2000-0000-7000-8000-0000000000a2', name: 'Bravo' },
  { playerId: '019e2000-0000-7000-8000-0000000000a3', name: 'Charlie' },
];

const ALL_PERMS = ['mod:warn', 'mod:kick', 'mod:ban_temp', 'mod:ban_perm'];

function bulkResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(bulkResponse({}))),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BulkModerationModal', () => {
  it('renders nothing while closed', () => {
    const { container } = render(
      <BulkModerationModal
        serverId="srv-1"
        targets={null}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('never lists or submits the operator themselves', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        selfPlayerId={TARGETS[1]?.playerId ?? null}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Charlie')).toBeTruthy();
    expect(screen.queryByText('Bravo')).toBeNull();
    expect(screen.getByText(/2\s+игроков/)).toBeTruthy();
  });

  it('offers only the action types the catalog keys allow', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:kick']}
        onOpenChange={() => undefined}
      />,
    );
    const select = screen.getByLabelText('Действие') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['kick']);
  });

  it('drops the permanent ban length without mod:ban_perm', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:ban_temp']}
        onOpenChange={() => undefined}
      />,
    );
    // Срок — плитки-кнопки, а не <select>: без mod:ban_perm плитки
    // «Навсегда» (ban_length '0') в группе просто нет.
    const lengths = screen.getByLabelText('Срок бана');
    expect(within(lengths).queryByRole('button', { name: 'Навсегда' })).not.toBeInTheDocument();
  });

  it('keeps «Далее» disabled until a reason is typed', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
      />,
    );
    const next = screen.getByRole('button', { name: 'Далее' });
    expect(next).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    expect(next).toBeEnabled();
  });

  it('blocks the ban confirmation until the target count is typed back', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Действие'), { target: { value: 'ban' } });
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));

    expect(screen.getByText('Подтвердите массовое действие')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Подтвердить' });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Введите количество целей'), {
      target: { value: '2' },
    });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Введите количество целей'), {
      target: { value: '3' },
    });
    expect(confirm).toBeEnabled();
  });

  it('confirms a kick without the count challenge but still behind a second step', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:kick']}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Мешает' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    expect(screen.queryByLabelText('Введите количество целей')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Подтвердить' })).toBeEnabled();
  });

  it('posts the bulk body and renders the applied/failed summary with per-target reasons', async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(
        bulkResponse({
          succeeded: 2,
          failed: 1,
          items: [
            {
              index: 0,
              ok: true,
              status: 200,
              code: null,
              message: null,
              action_id: null,
              ban_id: null,
            },
            {
              index: 1,
              ok: true,
              status: 200,
              code: null,
              message: null,
              action_id: null,
              ban_id: null,
            },
            {
              index: 2,
              ok: false,
              status: 409,
              code: 'timeout',
              message: null,
              action_id: null,
              ban_id: null,
            },
          ],
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onApplied = vi.fn();

    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
        onApplied={onApplied}
      />,
    );
    fireEvent.change(screen.getByLabelText('Действие'), { target: { value: 'ban' } });
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.click(
      within(screen.getByLabelText('Срок бана')).getByRole('button', { name: '7 дней' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.change(screen.getByLabelText('Введите количество целей'), {
      target: { value: '3' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await screen.findByText('Применено: 2 · Ошибок: 1');
    expect(screen.getByText(/Charlie/)).toBeInTheDocument();
    expect(screen.getByText(/Сервер не ответил вовремя/)).toBeInTheDocument();
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/moderation/bulk');
    expect(JSON.parse(init.body as string)).toEqual({
      confirm_bulk: true,
      action: 'ban',
      text: 'Читы',
      duration_minutes: 7 * 24 * 60,
      items: TARGETS.map((t) => ({ server_id: 'srv-1', player: t.playerId })),
    });
  });

  it('shows a Russian text, not the raw code, when the request is rejected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(bulkResponse({ error: 'forbidden' }, 403))),
    );
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:kick']}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Мешает' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    expect(await screen.findByText('Недостаточно прав для этого действия')).toBeInTheDocument();
    expect(screen.queryByText('forbidden')).toBeNull();
  });

  it('falls back to a generic Russian text with the status for an unknown code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(bulkResponse({ error: 'brand_new_code' }, 500))),
    );
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:kick']}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Мешает' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    // The status code is set apart from the reason (design spec §1.6).
    expect(await screen.findByText('Не удалось применить действие')).toBeInTheDocument();
    expect(screen.getByText('HTTP 500')).toBeInTheDocument();
  });

  it('keeps «Далее» disabled while a custom ban length is zero', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:ban_temp']}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Свой срок…' }));
    fireEvent.change(screen.getByLabelText('Длительность бана, число'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Длительность бана, число'), { target: { value: '0' } });

    expect(screen.getByRole('button', { name: 'Далее' })).toBeDisabled();
    expect(screen.getByLabelText('Длительность бана, число')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Длительность бана, число'), { target: { value: '3' } });
    expect(screen.getByRole('button', { name: 'Далее' })).toBeEnabled();
  });

  it('ignores the close button while the request is in flight', async () => {
    const onOpenChange = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:kick']}
        onOpenChange={onOpenChange}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Мешает' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Подтвердить' })).toBeDisabled());

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));

    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('closes on Отмена', () => {
    const onOpenChange = vi.fn();
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={onOpenChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('returns to the form from the confirmation step', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    expect(screen.getByLabelText('Причина')).toBeInTheDocument();
  });

  // Regression: LivePlayers rebuilds the targets array every render (a once-a-second column), so a reset keyed on array identity wiped the typing.
  it('keeps the typed reason when the parent re-renders with an equal targets array', () => {
    const { rerender } = render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });

    rerender(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS.map((target) => ({ ...target }))}
        permissions={[...ALL_PERMS]}
        onOpenChange={() => undefined}
      />,
    );

    expect((screen.getByLabelText('Причина') as HTMLTextAreaElement).value).toBe('Читы');
    expect(screen.getByRole('button', { name: 'Далее' })).toBeEnabled();
  });

  // Regression: LivePlayers clears its selection from `onApplied`, so names must come from the submitted batch, not the live selection.
  it('names failed targets on the result screen after the parent cleared the selection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          bulkResponse({
            succeeded: 2,
            failed: 1,
            items: [
              {
                index: 0,
                ok: true,
                status: 200,
                code: null,
                message: null,
                action_id: null,
                ban_id: null,
              },
              {
                index: 1,
                ok: true,
                status: 200,
                code: null,
                message: null,
                action_id: null,
                ban_id: null,
              },
              {
                index: 2,
                ok: false,
                status: 409,
                code: 'command_failed',
                message: null,
                action_id: null,
                ban_id: null,
              },
            ],
          }),
        ),
      ),
    );

    function Harness() {
      const [targets, setTargets] = useState<BulkModerationTarget[] | null>(TARGETS);
      return (
        <BulkModerationModal
          serverId="srv-1"
          targets={targets}
          permissions={['mod:kick']}
          onOpenChange={() => undefined}
          onApplied={() => setTargets([])}
        />
      );
    }

    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Мешает' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await screen.findByText('Применено: 2 · Ошибок: 1');
    expect(screen.getByText(/Charlie/)).toBeInTheDocument();
    expect(screen.getByText('Выбрано игроков: 3')).toBeInTheDocument();
  });

  it('renders no action form when the user holds no moderation key', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={[]}
        onOpenChange={() => undefined}
      />,
    );
    expect(screen.getByText('Нет прав на массовые действия модерации.')).toBeInTheDocument();
  });
  it('names the current step so the three screens do not blur into one', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
      />,
    );
    expect(screen.getByText('Шаг 1 из 3 · Параметры')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    expect(screen.getByText('Шаг 2 из 3 · Подтверждение')).toBeInTheDocument();
  });

  // Регрессия дизайна: клик мимо панели закрывал окно и безвозвратно стирал
  // набранную причину и выбранный срок.
  it('refuses the soft dismiss gestures once a reason has been typed', () => {
    const onOpenChange = vi.fn();
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={onOpenChange}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Массовое действие' });

    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();

    // Явный выход из окна при этом остаётся.
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('still closes on Escape while the form holds nothing worth losing', () => {
    const onOpenChange = vi.fn();
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={onOpenChange}
      />,
    );
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Массовое действие' }), {
      key: 'Escape',
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks the count challenge only for a bulk ban', () => {
    render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={ALL_PERMS}
        onOpenChange={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    expect(screen.queryByLabelText('Введите количество целей')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    fireEvent.change(screen.getByLabelText('Действие'), { target: { value: 'ban' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    expect(screen.getByLabelText('Введите количество целей')).toBeInTheDocument();
  });

  // On the server page `/api/v1/me` can land after the roster, so the modal mounts with no keys and learns permissions later.
  it('derives the default action and ban length from permissions that arrive after mount', async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(bulkResponse({ succeeded: 3, failed: 0, items: [] })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(
      <BulkModerationModal
        serverId="srv-1"
        targets={null}
        permissions={[]}
        onOpenChange={() => undefined}
      />,
    );
    rerender(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:ban_temp']}
        onOpenChange={() => undefined}
      />,
    );

    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Читы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.change(screen.getByLabelText('Введите количество целей'), {
      target: { value: '3' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(body.action).toBe('ban');
    // Первый пресет срока — '1h' (часовые пресеты добавлены в начало BAN_LENGTHS).
    expect(body.duration_minutes).toBe(60);
  });

  it('submits the first allowed action when permissions arrive while the modal is open', async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(bulkResponse({ succeeded: 3, failed: 0, items: [] })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={[]}
        onOpenChange={() => undefined}
      />,
    );
    rerender(
      <BulkModerationModal
        serverId="srv-1"
        targets={TARGETS}
        permissions={['mod:warn', 'mod:ban_temp']}
        onOpenChange={() => undefined}
      />,
    );
    // A controlled <select> whose state is not among its options silently
    // shows the first option, so assert on what is actually sent.
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Мешает' } });
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(body.action).toBe('warn');
  });
});
