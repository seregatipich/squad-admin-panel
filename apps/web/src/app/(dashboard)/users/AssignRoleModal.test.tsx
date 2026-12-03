// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoleView } from '@/lib/data/roles';
import { AssignRoleModal } from './AssignRoleModal';

const ROLES = [
  { id: 2, name: 'Модератор', kind: 'staff', rank: 40 },
  { id: 5, name: 'VIP', kind: 'special', rank: null },
] as RoleView[];
const SERVERS = [{ id: 'srv-1', name: 'Альфа' }];
const PLAYER = {
  id: 9,
  steam_id: '76561198000000009',
  eos_id: null,
  last_name: 'Новичок',
  steam_eos_conflict: false,
  first_seen_at: '2026-01-01T00:00:00Z',
  last_seen_at: '2026-12-01T00:00:00Z',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(postResponse: () => Response) {
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith('/api/v1/players?')) return json({ items: [PLAYER], next_cursor: null });
    if (init.method === 'POST') return postResponse();
    return json({ code: 'not_found', message: url, details: null, request_id: null }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  const props = { onClose: vi.fn(), onAssigned: vi.fn(), onRejected: vi.fn() };
  render(<AssignRoleModal roles={ROLES} servers={SERVERS} {...props} />);
  return { fetchMock, ...props };
}

async function pickPlayer() {
  fireEvent.change(screen.getByLabelText('Игрок'), { target: { value: 'Нов' } });
  const hit = await screen.findByRole('button', { name: /Новичок/ }, { timeout: 2000 });
  await act(async () => fireEvent.click(hit));
}

describe('AssignRoleModal', () => {
  it('finds a player and sends POST /players/{id}/roles with role, scope, expiry and comment', async () => {
    const { fetchMock, onAssigned } = setup(() =>
      json({ id: 30, role_name: 'VIP', player_id: 9 }, 201),
    );
    await pickPlayer();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/players?q=%D0%9D%D0%BE%D0%B2&limit=8');
    fireEvent.change(screen.getByLabelText('Роль'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Где действует'), { target: { value: 'srv-1' } });
    fireEvent.change(screen.getByLabelText('Действует до'), {
      target: { value: '2030-01-02T03:04' },
    });
    fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: ' донат ' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Выдать' })));
    const post = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    );
    expect(post?.[0]).toBe('/api/v1/players/9/roles');
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      role_id: 5,
      server_id: 'srv-1',
      expires_at: new Date('2030-01-02T03:04').toISOString(),
      comment: 'донат',
    });
    await waitFor(() =>
      expect(onAssigned).toHaveBeenCalledWith(expect.objectContaining({ id: 30 })),
    );
  });

  it('sends a global, open-ended assignment by default', async () => {
    const { fetchMock } = setup(() => json({ id: 31 }, 201));
    await pickPlayer();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Выдать' })));
    const post = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    );
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      role_id: 2,
      server_id: null,
      expires_at: null,
      comment: null,
    });
  });

  it('asks for a player before sending anything', async () => {
    const { fetchMock } = setup(() => json({}, 201));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Выдать' })));
    expect(screen.getByText('Выберите игрока.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the backend reason for a refused assignment', async () => {
    setup(() =>
      json({ code: 'staff_role_exists', message: 'x', details: null, request_id: null }, 409),
    );
    await pickPlayer();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Выдать' })));
    expect(
      await screen.findByText(
        'У игрока уже есть роль персонала в этой области — сначала снимите её.',
      ),
    ).toBeInTheDocument();
  });

  it('hands a 403 to the page', async () => {
    const { onRejected } = setup(() =>
      json({ code: 'forbidden', message: 'x', details: null, request_id: null }, 403),
    );
    await pickPlayer();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Выдать' })));
    await waitFor(() => expect(onRejected).toHaveBeenCalled());
  });
});
