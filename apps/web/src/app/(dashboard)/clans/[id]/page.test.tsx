// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const held = new Set<string>();
const push = vi.fn();
let routeId = '1';
vi.mock('@/lib/me-context', () => ({ useHolds: (permission: string) => held.has(permission) }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: routeId }),
  useRouter: () => ({ push, refresh: vi.fn() }),
  usePathname: () => `/clans/${routeId}`,
  useSearchParams: () => new URLSearchParams(),
}));

import ClanPage from './page';

const clan = (over: Record<string, unknown> = {}) => ({
  id: 1,
  tag: 'VDV',
  name: 'ВДВ Север',
  source: 'panel',
  priority_expires_at: null,
  member_count: 1,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...over,
});
const member = {
  player_id: 42,
  name: 'Боец',
  steam_id: '76561198000000042',
  eos_id: null,
  joined_at: '2026-02-01T00:00:00Z',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const envelope = (code: string) => ({ code, message: code, details: null, request_id: null });

type Route = (url: string, init: RequestInit) => Response | undefined;
function stub(route: Route = () => undefined, base = clan()) {
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const custom = route(url, init);
    if (custom) return custom;
    if (url.startsWith('/api/v1/clans/1/members'))
      return json({ items: [member], next_cursor: null });
    if (url === '/api/v1/clans/1') return json(base);
    return json(envelope('not_found'), 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const calls = (fetchMock: ReturnType<typeof stub>) =>
  fetchMock.mock.calls.map(
    ([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url}`,
  );
const bodyOf = (fetchMock: ReturnType<typeof stub>, method: string) => {
  const found = fetchMock.mock.calls.find(
    ([, init]) => (init as RequestInit | undefined)?.method === method,
  );
  return JSON.parse(String((found?.[1] as RequestInit).body));
};

beforeEach(() => {
  held.clear();
  push.mockClear();
  routeId = '1';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ClanPage', () => {
  it('shows the clan and its members read-only without clans:manage', async () => {
    const fetchMock = stub();
    await act(async () => render(<ClanPage />));
    expect(await screen.findByRole('heading', { name: '[VDV] ВДВ Север' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Боец' })).toHaveAttribute(
      'href',
      '/all-players/42',
    );
    expect(screen.getByText('Без приоритета')).toBeInTheDocument();
    expect(calls(fetchMock)).toContain('GET /api/v1/clans/1/members?limit=100');
    expect(screen.queryByText('Настройки клана')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Убрать' })).not.toBeInTheDocument();
  });

  it('says the roster is empty', async () => {
    stub((url) =>
      url.startsWith('/api/v1/clans/1/members')
        ? json({ items: [], next_cursor: null })
        : undefined,
    );
    await act(async () => render(<ClanPage />));
    expect(await screen.findByText('В клане пока никого нет')).toBeInTheDocument();
  });

  it('shows not found for a missing clan', async () => {
    stub((url) => (url === '/api/v1/clans/1' ? json(envelope('not_found'), 404) : undefined));
    await act(async () => render(<ClanPage />));
    expect(await screen.findByRole('button', { name: /Повторить/ })).toBeInTheDocument();
  });

  it('adds pasted players with POST /clans/{id}/members', async () => {
    held.add('clans:manage');
    const fetchMock = stub((_url, init) =>
      init.method === 'POST' ? json(clan({ member_count: 3 })) : undefined,
    );
    await act(async () => render(<ClanPage />));
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Добавить участников' })),
    );
    fireEvent.change(screen.getByLabelText('Игроки'), {
      target: { value: '76561198000000001\n7, 7' },
    });
    expect(screen.getByText('Распознано: 2')).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Добавить' })));
    expect(bodyOf(fetchMock, 'POST')).toEqual({ players: ['76561198000000001', '7'] });
    expect(await screen.findByText('Добавлено игроков: 2.')).toBeInTheDocument();
  });

  it('removes a member after confirmation', async () => {
    held.add('clans:manage');
    const fetchMock = stub((_url, init) =>
      init.method === 'DELETE' ? json(clan({ member_count: 0 })) : undefined,
    );
    await act(async () => render(<ClanPage />));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Убрать' })));
    await act(async () =>
      fireEvent.click(screen.getAllByRole('button', { name: 'Убрать' }).at(-1) as HTMLElement),
    );
    expect(calls(fetchMock)).toContain('DELETE /api/v1/clans/1/members/42');
    expect(await screen.findByText('Боец больше не в клане.')).toBeInTheDocument();
  });

  it('renames a panel clan and sends only the changed fields', async () => {
    held.add('clans:manage');
    const fetchMock = stub((_url, init) =>
      init.method === 'PATCH' ? json(clan({ name: 'Юг' })) : undefined,
    );
    await act(async () => render(<ClanPage />));
    fireEvent.change(await screen.findByLabelText('Название'), { target: { value: 'Юг' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Сохранить' })));
    expect(bodyOf(fetchMock, 'PATCH')).toEqual({ name: 'Юг' });
    expect(await screen.findByText('Клан сохранён.')).toBeInTheDocument();
  });

  it('lets an RNSquadJS clan change only its priority', async () => {
    held.add('clans:manage');
    const fetchMock = stub(
      (_url, init) => (init.method === 'PATCH' ? json(clan({ source: 'rnsquadjs' })) : undefined),
      clan({ source: 'rnsquadjs', priority_expires_at: '2099-01-01T00:00:00Z' }),
    );
    await act(async () => render(<ClanPage />));
    expect(await screen.findByText('Клан ведёт RNSquadJS')).toBeInTheDocument();
    expect(screen.getByLabelText('Название')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Добавить участников' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Удалить клан…' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Убрать' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Снять приоритет' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Сохранить' })));
    expect(bodyOf(fetchMock, 'PATCH')).toEqual({ priority_expires_at: null });
  });

  it('deletes a panel clan after the tag challenge', async () => {
    held.add('clans:manage');
    const fetchMock = stub((_url, init) =>
      init.method === 'DELETE' ? new Response(null, { status: 204 }) : undefined,
    );
    await act(async () => render(<ClanPage />));
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Удалить клан…' })),
    );
    fireEvent.change(screen.getByLabelText('Повторите тег клана'), { target: { value: 'VDV' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Удалить клан' })));
    expect(calls(fetchMock)).toContain('DELETE /api/v1/clans/1');
    await waitFor(() => expect(push).toHaveBeenCalledWith('/clans'));
  });

  it('explains managed_by_rnsquadjs', async () => {
    held.add('clans:manage');
    stub((_url, init) =>
      init.method === 'PATCH' ? json(envelope('managed_by_rnsquadjs'), 409) : undefined,
    );
    await act(async () => render(<ClanPage />));
    fireEvent.change(await screen.findByLabelText('Тег'), { target: { value: 'NEW' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Сохранить' })));
    expect(
      await screen.findByText(
        'Этот клан ведёт RNSquadJS — состав, тег и название меняются только там.',
      ),
    ).toBeInTheDocument();
  });

  it('rejects an id that is not a number without asking the API', async () => {
    routeId = 'abc';
    const fetchMock = stub();
    await act(async () => render(<ClanPage />));
    expect(screen.getByText('Клан не найден')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
