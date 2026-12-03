// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { triggerPermach } from '@/lib/permach';
import { QuickModerationDialog, truncateReason } from './QuickModerationDialog';

vi.mock('@/lib/permach', () => ({ triggerPermach: vi.fn() }));

afterEach(() => {
  vi.mocked(triggerPermach).mockClear();
  cleanup();
  vi.unstubAllGlobals();
});

const TARGET = { playerId: '76561198000000001', name: 'ProCheater' };
const ALL_PERMS = ['mod:warn', 'mod:kick', 'mod:ban_temp', 'mod:ban_perm'];
const SERVER = '11111111-1111-4111-8111-111111111111';

const okItem = {
  index: 0,
  ok: true,
  status: 200,
  code: null,
  message: null,
  action_id: 1,
  ban_id: null,
};
const answer = (item: object) =>
  new Response(JSON.stringify({ succeeded: 1, failed: 0, items: [item] }), { status: 200 });

function stubFetch(response: () => Response | Promise<Response> = () => answer(okItem)) {
  const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(response()),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderDialog(action: 'warn' | 'kick' | 'ban', onApplied = vi.fn()) {
  render(
    <QuickModerationDialog
      serverId={SERVER}
      request={{ action, target: TARGET }}
      permissions={ALL_PERMS}
      onClose={() => {}}
      onApplied={onApplied}
    />,
  );
  return onApplied;
}

function submit(button: RegExp, reason = 'читы') {
  fireEvent.change(screen.getByLabelText(/причина/i), { target: { value: reason } });
  fireEvent.click(screen.getByRole('button', { name: button }));
}

const sentBody = (fetchMock: ReturnType<typeof stubFetch>) =>
  JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;

describe('QuickModerationDialog → POST /moderation/bulk', () => {
  it('sends a kick as BulkRequest with one target on this server', async () => {
    const fetchMock = stubFetch();
    const onApplied = renderDialog('kick');
    submit(/^кик$/i);
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/v1/moderation/bulk');
    expect(sentBody(fetchMock)).toEqual({
      confirm_bulk: true,
      action: 'kick',
      text: 'читы',
      items: [{ server_id: SERVER, player: TARGET.playerId }],
    });
  });

  it('sends the ban length as duration_minutes', async () => {
    const fetchMock = stubFetch();
    renderDialog('ban');
    fireEvent.click(await screen.findByRole('button', { name: '1 день' }));
    submit(/^забанить$/i);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(sentBody(fetchMock)).toMatchObject({ action: 'ban', duration_minutes: 1440 });
    expect(triggerPermach).not.toHaveBeenCalled();
  });

  it('omits duration_minutes for a permanent ban and fires the permach effect once applied', async () => {
    const fetchMock = stubFetch();
    renderDialog('ban');
    fireEvent.click(await screen.findByRole('button', { name: 'Навсегда' }));
    expect(screen.getByText('Пермач')).toBeTruthy();
    submit(/^забанить$/i);
    await waitFor(() => expect(triggerPermach).toHaveBeenCalledTimes(1));
    expect(sentBody(fetchMock)).not.toHaveProperty('duration_minutes');
  });

  it('shows the failed item in Russian and keeps the dialog open', async () => {
    stubFetch(() =>
      answer({ ...okItem, ok: false, status: 404, code: 'not_found', message: 'not found' }),
    );
    const onApplied = renderDialog('ban');
    fireEvent.click(await screen.findByRole('button', { name: 'Навсегда' }));
    submit(/^забанить$/i);
    expect(await screen.findByText('Игрок не найден')).toBeTruthy();
    expect(onApplied).not.toHaveBeenCalled();
    expect(triggerPermach).not.toHaveBeenCalled();
  });

  it('shows a generic Russian text, not the backend message, for an unknown code', async () => {
    stubFetch(() =>
      answer({ ...okItem, ok: false, status: 409, code: 'odd', message: 'Odd thing' }),
    );
    renderDialog('warn');
    submit(/^предупредить$/i);
    expect(await screen.findByText('Не удалось выполнить действие. Повторите позже.')).toBeTruthy();
    expect(screen.queryByText('Odd thing')).toBeNull();
  });

  it('translates the rank refusal of an item', async () => {
    stubFetch(() =>
      answer({
        ...okItem,
        ok: false,
        status: 403,
        code: 'insufficient_rank',
        message: 'target has an equal or higher rank',
      }),
    );
    renderDialog('kick');
    submit(/^кик$/i);
    expect(await screen.findByText(/равным или более высоким рангом/)).toBeTruthy();
    expect(screen.queryByText(/target has/)).toBeNull();
  });

  it('reports a malformed answer', async () => {
    stubFetch(() => new Response('{"oops":1}', { status: 200 }));
    const onApplied = renderDialog('kick');
    submit(/^кик$/i);
    expect(await screen.findByText(/Некорректный ответ сервера/)).toBeTruthy();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it('asks for a reason before sending anything', async () => {
    const fetchMock = stubFetch();
    renderDialog('kick');
    fireEvent.click(screen.getByRole('button', { name: /^кик$/i }));
    expect(await screen.findByText(/Укажите причину/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('has no ban-subject choice: the backend bans the player, not one identifier', async () => {
    stubFetch();
    renderDialog('ban');
    expect(await screen.findByLabelText(/срок бана/i)).toBeTruthy();
    expect(screen.queryByText(/что банить/i)).toBeNull();
  });
});

describe('truncateReason', () => {
  it('leaves a short text alone', () => {
    expect(truncateReason('читы')).toBe('читы');
  });

  it('cuts to 300 UTF-16 units', () => {
    expect(truncateReason('a'.repeat(400))).toHaveLength(300);
  });

  it('does not leave half of a surrogate pair at the cut', () => {
    const text = `${'a'.repeat(299)}😀`;
    expect(truncateReason(text)).toBe('a'.repeat(299));
  });
});
