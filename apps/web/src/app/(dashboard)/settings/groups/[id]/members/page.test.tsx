// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import RoleMembersPage from './page';

const member = (id: number, name: string | null, extra: Record<string, unknown> = {}) => ({
  id,
  player_id: id * 10,
  steam_id: `7656119800000000${id}`,
  eos_id: null,
  player_name: name,
  role_id: 5,
  role_name: 'Куратор',
  role_kind: 'staff',
  rank: 22,
  server_id: null,
  expires_at: null,
  active: true,
  granted_by_player_id: null,
  granted_by_service_account_id: null,
  comment: 'за помощь',
  created_at: '2026-12-01T00:00:00Z',
  ...extra,
});
const ROLE = {
  id: 5,
  name: 'Куратор',
  kind: 'staff',
  rank: 22,
  permissions: [],
  admins_cfg_group: null,
  game_permissions: [],
  builtin: false,
  created_by_player_id: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  active_members: 2,
};

interface Stub {
  members?: (url: string) => Response;
  mutation?: Response;
}

function stub(opts: Stub = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'POST')
        return Promise.resolve(opts.mutation ?? json({ applied: 1, skipped: [] }));
      if (url.startsWith('/api/v1/roles/5/members/export'))
        return Promise.resolve(json({ role_id: 5, role_name: 'Куратор', members: [] }));
      if (url.startsWith('/api/v1/roles/5/members'))
        return Promise.resolve(
          opts.members?.(url) ??
            json({
              items: [member(1, 'Иван'), member(2, null, { server_id: 's1', active: false })],
              next_cursor: null,
            }),
        );
      if (url.startsWith('/api/v1/roles/5')) return Promise.resolve(json(ROLE));
      if (url.startsWith('/api/v1/servers'))
        return Promise.resolve(json({ items: [{ id: 's1', name: 'Narva' }], next_cursor: null }));
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  return calls;
}

async function mount(permissions: string[]) {
  await act(async () => {
    render(
      <MeProvider initialMe={meWith(permissions)}>
        <Suspense fallback={null}>
          <RoleMembersPage params={Promise.resolve({ id: '5' })} />
        </Suspense>
      </MeProvider>,
    );
  });
}

async function renderPage(permissions = ['roles:read', 'roles:manage']) {
  await mount(permissions);
  await screen.findByRole('table');
}

const posts = (calls: ReturnType<typeof stub>) => calls.filter((c) => c.method === 'POST');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('role members page', () => {
  it('lists members with player links, server names and state', async () => {
    const calls = stub();
    await renderPage();
    expect(await screen.findByRole('link', { name: 'Иван' })).toHaveAttribute(
      'href',
      '/all-players/10',
    );
    expect(screen.getByRole('link', { name: '76561198000000002' })).toHaveAttribute(
      'href',
      '/all-players/20',
    );
    expect(await screen.findByText('Narva')).toBeInTheDocument();
    expect(screen.getByText('Истекла')).toBeInTheDocument();
    expect(screen.getByText('Глобально')).toBeInTheDocument();
    expect(await screen.findByText(/Участников: 2/)).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/v1/roles/5/members?limit=50')).toBe(true);
  });

  it('loads the next page with the cursor', async () => {
    const calls = stub({
      members: (url) =>
        url.includes('cursor=c2')
          ? json({ items: [member(3, 'Пётр')], next_cursor: null })
          : json({ items: [member(1, 'Иван')], next_cursor: 'c2' }),
    });
    await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Показать ещё' }));
    expect(await screen.findByRole('link', { name: 'Пётр' })).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/v1/roles/5/members?cursor=c2&limit=50')).toBe(true);
  });

  it('shows the empty state', async () => {
    stub({ members: () => json({ items: [], next_cursor: null }) });
    await mount(['roles:read']);
    expect(await screen.findByText('У роли пока нет участников')).toBeInTheDocument();
  });

  it('explains a missing permission', async () => {
    stub({
      members: () =>
        json(
          {
            code: 'forbidden',
            message: 'no',
            details: { permission: 'roles:read' },
            request_id: null,
          },
          403,
        ),
    });
    await mount([]);
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });

  it('is read-only without roles:manage', async () => {
    stub();
    await renderPage(['roles:read']);
    expect(screen.queryByRole('button', { name: 'Добавить' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Экспорт' })).toBeInTheDocument();
  });

  it('imports one id per line through POST /roles/{id}/members/import', async () => {
    const calls = stub({
      mutation: json({ applied: 1, skipped: [{ item: 1, code: 'already_assigned' }] }),
    });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    fireEvent.change(screen.getByLabelText(/Игроки/), {
      target: { value: '76561198000000009\n76561198000000008' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Назначить' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toMatchObject({
      url: '/api/v1/roles/5/members/import',
      body: { members: [{ steam_id: '76561198000000009' }, { steam_id: '76561198000000008' }] },
    });
    expect(
      await screen.findByText(/Назначено: 1\. Пропущено 1: 1 — уже назначена/),
    ).toBeInTheDocument();
  });

  it('rejects an unparsable import locally', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    fireEvent.change(screen.getByLabelText(/Игроки/), { target: { value: 'Иван' } });
    fireEvent.click(screen.getByRole('button', { name: 'Назначить' }));
    expect(await screen.findByText(/Не похоже на SteamID64/)).toBeInTheDocument();
    expect(posts(calls)).toHaveLength(0);
  });

  it('removes the selected members through bulk-delete after confirmation', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать Иван' }));
    fireEvent.click(screen.getByRole('button', { name: 'Снять роль' }));
    const dialog = await screen.findByRole('dialog', { name: 'Снять роль' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Снять роль' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toMatchObject({
      url: '/api/v1/roles/5/members/bulk-delete',
      body: { assignment_ids: [1] },
    });
    expect(await screen.findByText('Снято: 1.')).toBeInTheDocument();
  });

  it('exports through GET /roles/{id}/members/export', async () => {
    const calls = stub();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Экспорт' }));
    await waitFor(() =>
      expect(calls.some((c) => c.url === '/api/v1/roles/5/members/export')).toBe(true),
    );
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
  });
});
