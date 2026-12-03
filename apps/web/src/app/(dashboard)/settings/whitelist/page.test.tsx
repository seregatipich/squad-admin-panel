// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const held = new Set<string>();
vi.mock('@/lib/me-context', () => ({ useHolds: (permission: string) => held.has(permission) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/settings/whitelist',
  useSearchParams: () => new URLSearchParams(),
}));

import WhitelistSettingsPage from './page';

const SERVER = '11111111-1111-1111-1111-111111111111';
const request = (over: Record<string, unknown> = {}) => ({
  id: 5,
  player_id: 42,
  steam_id: '76561198000000001',
  player_name: 'Ivan',
  server_id: null,
  message: 'Играю два года',
  state: 'pending',
  decided_by_player_id: null,
  decided_by_service_account_id: null,
  decided_at: null,
  decision_comment: null,
  role_assignment_id: null,
  created_at: '2026-12-01T10:00:00Z',
  ...over,
});
const member = (over: Record<string, unknown> = {}) => ({
  assignment_id: 12,
  player_id: 42,
  steam_id: '76561198000000001',
  eos_id: null,
  player_name: 'Ivan',
  server_id: SERVER,
  expires_at: null,
  comment: 'ветеран',
  granted_by_player_id: 1,
  granted_by_service_account_id: null,
  created_at: '2026-12-01T10:00:00Z',
  ...over,
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const envelope = (code: string) => ({ code, message: code, details: null, request_id: null });
const page = (items: unknown[]) => json({ items, next_cursor: null });

function stub(route: (url: string, init: RequestInit) => Response | undefined = () => undefined) {
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const routed = route(url, init);
    if (routed) return routed;
    if (url.startsWith('/api/v1/servers')) return page([{ id: SERVER, name: 'Север' }]);
    if (url.startsWith('/api/v1/whitelist/members')) return page([member()]);
    if (url.startsWith('/api/v1/whitelist')) return page([request()]);
    return json(envelope('not_found'), 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const calls = (fetchMock: ReturnType<typeof stub>) =>
  fetchMock.mock.calls.map(([url, init]) => ({
    line: `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url}`,
    body: (init as RequestInit | undefined)?.body,
  }));
const lines = (fetchMock: ReturnType<typeof stub>) => calls(fetchMock).map((c) => c.line);

beforeEach(() => held.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WhitelistSettingsPage', () => {
  it('lists pending requests from GET /whitelist without actions for a viewer', async () => {
    const fetchMock = stub();
    await act(async () => render(<WhitelistSettingsPage />));
    const row = (await screen.findByText('Играю два года')).closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('Ivan');
    expect(row).toHaveTextContent('Все серверы');
    expect(row).toHaveTextContent('Ждёт решения');
    expect(lines(fetchMock)).toContain('GET /api/v1/whitelist?limit=50&state=pending');
    expect(within(row).queryByRole('button', { name: 'Одобрить' })).not.toBeInTheDocument();
  });

  it('says the queue is empty and where requests come from', async () => {
    stub((url) => (url.startsWith('/api/v1/whitelist?') ? page([]) : undefined));
    await act(async () => render(<WhitelistSettingsPage />));
    expect(await screen.findByText('Новых заявок нет')).toBeInTheDocument();
    expect(screen.getByText(/новые появятся здесь/)).toBeInTheDocument();
  });

  it('filters by state and server and offers to go back to pending', async () => {
    const fetchMock = stub((url) => (url.includes('state=rejected') ? page([]) : undefined));
    await act(async () => render(<WhitelistSettingsPage />));
    await screen.findByText('Играю два года');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Статус заявки'), { target: { value: 'rejected' } });
    });
    await waitFor(() => expect(screen.getByLabelText('Сервер')).toHaveTextContent('Только Север'));
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: SERVER } });
    });
    expect(await screen.findByText('Заявок с такими фильтрами нет')).toBeInTheDocument();
    expect(lines(fetchMock)).toContain(
      `GET /api/v1/whitelist?limit=50&state=rejected&server_id=${SERVER}`,
    );
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Показать ждущие решения' })),
    );
    expect(await screen.findByText('Играю два года')).toBeInTheDocument();
  });

  it('approves a request with an end date and drops it from the pending list', async () => {
    held.add('whitelist:manage');
    const fetchMock = stub((url, init) =>
      init.method === 'POST' && url.endsWith('/approve')
        ? json(request({ state: 'approved', role_assignment_id: 12 }))
        : undefined,
    );
    await act(async () => render(<WhitelistSettingsPage />));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Одобрить' })));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Действует до'), {
      target: { value: '2099-01-02T03:04' },
    });
    await act(async () =>
      fireEvent.click(within(dialog).getByRole('button', { name: 'Одобрить' })),
    );
    const post = calls(fetchMock).find((c) => c.line === 'POST /api/v1/whitelist/5/approve');
    expect(JSON.parse(String(post?.body))).toEqual({
      comment: null,
      expires_at: new Date('2099-01-02T03:04').toISOString(),
    });
    expect(await screen.findByText('Ivan добавлен в whitelist.')).toBeInTheDocument();
    expect(screen.queryByText('Играю два года')).not.toBeInTheDocument();
  });

  it('rejects a request with a comment and keeps it under the «Все заявки» filter', async () => {
    held.add('whitelist:manage');
    const fetchMock = stub((url, init) =>
      init.method === 'POST' && url.endsWith('/reject')
        ? json(request({ state: 'rejected', decision_comment: 'мало часов' }))
        : undefined,
    );
    await act(async () => render(<WhitelistSettingsPage />));
    await screen.findByText('Играю два года');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Статус заявки'), { target: { value: '' } });
    });
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Отклонить' })),
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Комментарий/), {
      target: { value: ' мало часов ' },
    });
    await act(async () =>
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отклонить' })),
    );
    const post = calls(fetchMock).find((c) => c.line === 'POST /api/v1/whitelist/5/reject');
    expect(JSON.parse(String(post?.body))).toEqual({ comment: 'мало часов' });
    expect(lines(fetchMock)).toContain('GET /api/v1/whitelist?limit=50');
    const row = (await screen.findByText('Играю два года')).closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('Отклонена');
    expect(row).toHaveTextContent('мало часов');
  });

  it('reloads when someone else already decided the request', async () => {
    held.add('whitelist:manage');
    const fetchMock = stub((_url, init) =>
      init.method === 'POST' ? json(envelope('already_decided'), 409) : undefined,
    );
    await act(async () => render(<WhitelistSettingsPage />));
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Отклонить' })),
    );
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Отклонить' }),
      ),
    );
    await waitFor(() =>
      expect(
        lines(fetchMock).filter((l) => l === 'GET /api/v1/whitelist?limit=50&state=pending'),
      ).toHaveLength(2),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows no access when GET /whitelist is forbidden', async () => {
    stub((url) =>
      url.startsWith('/api/v1/whitelist')
        ? json({ ...envelope('forbidden'), details: { permission: 'whitelist:manage' } }, 403)
        : undefined,
    );
    await act(async () => render(<WhitelistSettingsPage />));
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });

  it('lists members, adds one by SteamID and removes one', async () => {
    held.add('whitelist:manage');
    const fetchMock = stub((url, init) => {
      if (init.method === 'POST' && url === '/api/v1/whitelist/members')
        return json(member({ assignment_id: 13, player_name: 'Petr', server_id: null }), 201);
      if (init.method === 'DELETE') return json(member());
      return undefined;
    });
    await act(async () => render(<WhitelistSettingsPage />));
    await screen.findByText('Играю два года');
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Участники' })));
    const row = (await screen.findByText('ветеран')).closest('tr') as HTMLElement;
    await waitFor(() => expect(row).toHaveTextContent('Север'));
    expect(row).toHaveTextContent('Бессрочно');
    expect(lines(fetchMock)).toContain('GET /api/v1/whitelist/members?limit=100');

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Добавить игрока' })));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Игрок'), {
      target: { value: ' 76561198000000002 ' },
    });
    await act(async () =>
      fireEvent.click(within(dialog).getByRole('button', { name: 'Добавить' })),
    );
    const post = calls(fetchMock).find((c) => c.line === 'POST /api/v1/whitelist/members');
    expect(JSON.parse(String(post?.body))).toEqual({
      player: '76561198000000002',
      server_id: null,
      expires_at: null,
      comment: null,
    });
    expect(await screen.findByText('Petr добавлен в whitelist.')).toBeInTheDocument();

    await act(async () =>
      fireEvent.click(
        within(
          await screen.findByText('ветеран').then((c) => c.closest('tr') as HTMLElement),
        ).getByRole('button', { name: 'Убрать' }),
      ),
    );
    await act(async () =>
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Убрать' })),
    );
    expect(lines(fetchMock)).toContain('DELETE /api/v1/whitelist/members/12');
    expect(await screen.findByText('Ivan убран из whitelist.')).toBeInTheDocument();
  });

  it('explains invalid_player_id when adding', async () => {
    held.add('whitelist:manage');
    stub((_url, init) =>
      init.method === 'POST' ? json(envelope('invalid_player_id'), 400) : undefined,
    );
    await act(async () => render(<WhitelistSettingsPage />));
    await screen.findByText('Играю два года');
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Участники' })));
    await screen.findByText('ветеран');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Добавить игрока' })));
    fireEvent.change(screen.getByLabelText('Игрок'), { target: { value: 'abc' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Добавить' })));
    expect(await screen.findByText(/Не удалось распознать игрока/)).toBeInTheDocument();
  });
});
