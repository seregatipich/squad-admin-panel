// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const held = new Set<string>();
vi.mock('@/lib/me-context', () => ({ useHolds: (permission: string) => held.has(permission) }));
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/users'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import { StaffBrowser } from './StaffBrowser';

const ROLES = [
  { id: 2, name: 'Модератор', kind: 'staff', rank: 40, permissions: [], builtin: false },
  { id: 5, name: 'VIP', kind: 'special', rank: null, permissions: [], builtin: false },
];
const SERVERS = [{ id: 'srv-1', name: 'Альфа' }];

function assignment(over: Record<string, unknown> = {}) {
  return {
    id: 11,
    player_id: 7,
    steam_id: '76561198000000001',
    eos_id: null,
    player_name: 'Сергей',
    role_id: 2,
    role_name: 'Модератор',
    role_kind: 'staff',
    rank: 40,
    server_id: 'srv-1',
    expires_at: null,
    active: true,
    granted_by_player_id: 1,
    granted_by_service_account_id: null,
    comment: 'за порядок',
    created_at: '2026-11-01T10:00:00Z',
    ...over,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Route = (url: string, init: RequestInit) => Response | undefined;

function stubApi(extra: Route = () => undefined) {
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const custom = extra(url, init);
    if (custom) return custom;
    if (url.startsWith('/api/v1/roles?')) return json({ items: ROLES, next_cursor: null });
    if (url.startsWith('/api/v1/servers?')) return json({ items: SERVERS, next_cursor: null });
    if (url.startsWith('/api/v1/staff')) return json({ items: [assignment()], next_cursor: null });
    if (url.startsWith('/api/v1/roles/5/members'))
      return json({
        items: [
          assignment({
            id: 12,
            role_id: 5,
            role_name: 'VIP',
            role_kind: 'special',
            rank: null,
            server_id: null,
          }),
        ],
        next_cursor: null,
      });
    return json({ code: 'not_found', message: url, details: null, request_id: null }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const calls = (fetchMock: ReturnType<typeof stubApi>) =>
  fetchMock.mock.calls.map(
    ([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url}`,
  );

beforeEach(() => held.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('StaffBrowser', () => {
  it('lists active staff from GET /staff with role, scope and comment', async () => {
    held.add('roles:read');
    const fetchMock = stubApi();
    await act(async () => render(<StaffBrowser />));
    const row = (await screen.findByRole('link', { name: 'Сергей' })).closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('Модератор');
    expect(row).toHaveTextContent('ранг 40');
    expect(await within(row).findByText('Альфа')).toBeInTheDocument();
    expect(row).toHaveTextContent('бессрочно');
    expect(row).toHaveTextContent('за порядок');
    expect(screen.getByRole('link', { name: 'Сергей' })).toHaveAttribute('href', '/all-players/7');
    expect(calls(fetchMock)).toContain('GET /api/v1/staff?limit=50');
    expect(screen.queryByRole('button', { name: 'Выдать роль' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Снять' })).not.toBeInTheDocument();
  });

  it('filters staff by server and shows a role roster from GET /roles/{id}/members', async () => {
    const fetchMock = stubApi();
    await act(async () => render(<StaffBrowser />));
    await screen.findByRole('option', { name: 'Альфа' });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: 'srv-1' } });
    });
    await waitFor(() =>
      expect(calls(fetchMock)).toContain('GET /api/v1/staff?server_id=srv-1&limit=50'),
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Роль'), { target: { value: '5' } });
    });
    await waitFor(() => expect(calls(fetchMock)).toContain('GET /api/v1/roles/5/members?limit=50'));
    expect(await screen.findByText('особая')).toBeInTheDocument();
    expect(screen.getByText('Все серверы', { selector: 'td' })).toBeInTheDocument();
    expect(screen.getByLabelText('Сервер')).toBeDisabled();
  });

  it('says nobody matches and offers to reset the filters', async () => {
    stubApi((url) =>
      url.startsWith('/api/v1/staff') ? json({ items: [], next_cursor: null }) : undefined,
    );
    await act(async () => render(<StaffBrowser />));
    await screen.findByText('Персонала пока нет');
    await screen.findByRole('option', { name: 'Альфа' });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: 'srv-1' } });
    });
    expect(await screen.findByText('Никого не нашлось')).toBeInTheDocument();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' })),
    );
    expect(screen.getByLabelText('Сервер')).toHaveValue('');
  });

  it('loads the next page with «Показать ещё»', async () => {
    const fetchMock = stubApi((url) => {
      if (url === '/api/v1/staff?limit=50')
        return json({ items: [assignment()], next_cursor: 'c2' });
      if (url === '/api/v1/staff?cursor=c2&limit=50')
        return json({
          items: [assignment({ id: 13, player_id: 8, player_name: 'Второй' })],
          next_cursor: null,
        });
      return undefined;
    });
    await act(async () => render(<StaffBrowser />));
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Показать ещё' })),
    );
    expect(await screen.findByRole('link', { name: 'Второй' })).toBeInTheDocument();
    expect(calls(fetchMock)).toContain('GET /api/v1/staff?cursor=c2&limit=50');
  });

  it('shows the no-access state when GET /staff is forbidden', async () => {
    stubApi((url) =>
      url.startsWith('/api/v1/staff')
        ? json(
            {
              code: 'forbidden',
              message: 'no',
              details: { permission: 'roles:read' },
              request_id: null,
            },
            403,
          )
        : undefined,
    );
    await act(async () => render(<StaffBrowser />));
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });

  it('revokes a role with DELETE /players/{id}/roles/{assignmentId} after confirmation', async () => {
    held.add('roles:assign');
    const fetchMock = stubApi((_url, init) =>
      init.method === 'DELETE' ? new Response(null, { status: 204 }) : undefined,
    );
    await act(async () => render(<StaffBrowser />));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Снять' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Снять роль' })));
    expect(calls(fetchMock)).toContain('DELETE /api/v1/players/7/roles/11');
    expect(await screen.findByText('Роль «Модератор» снята с Сергей.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Сергей' })).not.toBeInTheDocument();
  });

  it('explains last_owner instead of removing the row', async () => {
    held.add('roles:assign');
    stubApi((_url, init) =>
      init.method === 'DELETE'
        ? json({ code: 'last_owner', message: 'x', details: null, request_id: null }, 409)
        : undefined,
    );
    await act(async () => render(<StaffBrowser />));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Снять' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Снять роль' })));
    expect(
      await screen.findByText('Это последний владелец панели — его роль снять нельзя.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Сергей' })).toBeInTheDocument();
  });
});
