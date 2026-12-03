// @vitest-environment happy-dom
// Reads need roles:read, changes roles:manage: the controls follow the grants and self-hide on a 403.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import GroupsPage from './page';

const role = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  kind: 'staff',
  rank: 20,
  permissions: ['bans:read'],
  admins_cfg_group: 'Mod',
  game_permissions: ['kick'],
  builtin: false,
  created_by_player_id: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ...extra,
});
const OWNER = role(1, 'Owner', { rank: 50, builtin: true });
const MOD = role(2, 'Модератор+');
const CAMERA = role(3, 'Cameraman', { kind: 'special', rank: null, permissions: [] });
const CATALOG = [
  { permission: 'bans:read', area: 'server_or_global', dangerous: false, default_min_rank: 10 },
  { permission: 'roles:manage', area: 'global', dangerous: true, default_min_rank: 50 },
];

function stub(mutation?: Response) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method !== 'GET') return Promise.resolve(mutation ?? json(MOD));
      if (url.startsWith('/api/v1/permissions'))
        return Promise.resolve(json({ items: CATALOG, next_cursor: null }));
      return Promise.resolve(json({ items: [OWNER, MOD, CAMERA], next_cursor: null }));
    }),
  );
  return calls;
}

async function renderPage(permissions = ['roles:read', 'roles:manage']) {
  render(
    <MeProvider initialMe={meWith(permissions)}>
      <GroupsPage />
    </MeProvider>,
  );
  await screen.findByRole('table');
}

async function rowAction(name: string, item: string) {
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: `Действия: ${name}` }));
  });
  return screen.findByRole('menuitem', { name: item });
}

const mutations = (calls: ReturnType<typeof stub>) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('groups page', () => {
  it('lists roles by rank with members links, kind and rights', async () => {
    const calls = stub();
    await renderPage();
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual([
      'Ownerвстроенная',
      'Модератор+',
      'Cameraman',
    ]);
    expect(screen.getByRole('link', { name: 'Модератор+' })).toHaveAttribute(
      'href',
      '/settings/groups/2/members',
    );
    expect(screen.getByText('1 игровых прав')).toBeInTheDocument();
    expect(calls[0]?.url).toBe('/api/v1/roles?limit=200');
  });

  it('is read-only without roles:manage', async () => {
    stub();
    await renderPage(['roles:read']);
    expect(screen.getByText('Только просмотр')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Новая роль' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Действия:/ })).not.toBeInTheDocument();
  });

  it('explains a missing read permission', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          json(
            {
              code: 'forbidden',
              message: 'no',
              details: { permission: 'roles:read' },
              request_id: null,
            },
            403,
          ),
        ),
      ),
    );
    render(
      <MeProvider initialMe={meWith([])}>
        <GroupsPage />
      </MeProvider>,
    );
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });

  it('creates a role with POST /roles from the real catalog', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Новая роль' }));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Куратор' } });
    fireEvent.change(screen.getByLabelText(/Ранг/), { target: { value: '22' } });
    fireEvent.click(await screen.findByLabelText(/^bans:read —/));
    expect(screen.getByLabelText(/^roles:manage — .*⚠/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/roles',
      method: 'POST',
      body: { name: 'Куратор', kind: 'staff', rank: 22, permissions: ['bans:read'] },
    });
    expect(await screen.findByText('Роль создана.')).toBeInTheDocument();
  });

  it('refuses a bad rank without calling the API', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Новая роль' }));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(await screen.findByText(/Ранг — целое число/)).toBeInTheDocument();
    expect(mutations(calls)).toHaveLength(0);
  });

  it('edits through PUT without the kind and locks name and rank of a built-in role', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(await rowAction('Owner', 'Изменить'));
    expect(screen.getByLabelText('Название')).toBeDisabled();
    expect(screen.getByLabelText(/Ранг/)).toBeDisabled();
    expect(screen.getByLabelText('Вид')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Группа Admins.cfg'), { target: { value: 'Boss' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    const put = mutations(calls)[0];
    expect(put).toMatchObject({ url: '/api/v1/roles/1', method: 'PUT' });
    expect(put?.body).toMatchObject({ name: 'Owner', rank: 50, admins_cfg_group: 'Boss' });
    expect(put?.body).not.toHaveProperty('kind');
  });

  it('offers no delete for a built-in role and deletes a custom one after the name is typed', async () => {
    const calls = stub();
    await renderPage();
    await rowAction('Owner', 'Изменить');
    expect(screen.queryByRole('menuitem', { name: 'Удалить…' })).not.toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(await rowAction('Модератор+', 'Удалить…'));
    const dialog = await screen.findByRole('dialog', { name: 'Удалить роль' });
    const confirm = within(dialog).getByRole('button', { name: 'Удалить роль' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Модератор+' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({ url: '/api/v1/roles/2', method: 'DELETE' });
  });

  it('translates role_name_taken, and drops the controls on a 403', async () => {
    stub(json({ code: 'role_name_taken', message: 'x', details: null, request_id: null }, 409));
    await renderPage();
    fireEvent.click(await rowAction('Модератор+', 'Изменить'));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByText('Роль с таким названием уже есть.')).toBeInTheDocument();
    cleanup();
    stub(
      json(
        {
          code: 'reauth_required',
          message: 'x',
          details: { permission: 'roles:manage' },
          request_id: null,
        },
        403,
      ),
    );
    await renderPage();
    fireEvent.click(await rowAction('Модератор+', 'Изменить'));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Новая роль' })).not.toBeInTheDocument(),
    );
  });
});
