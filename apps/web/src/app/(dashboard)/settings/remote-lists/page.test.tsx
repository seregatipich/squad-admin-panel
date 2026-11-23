// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import RemoteListsPage from './page';

/** Действия строки живут в «⋯» (шаблон 1.3): открыть меню строки и вернуть пункт. */
async function rowAction(trigger: string, name: string): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: trigger }));
  });
  return screen.findByRole('menuitem', { name });
}

const ME = {
  steam_id64: '76561198000000001',
  canonical_name: 'Alpha',
  permissions: ['config:edit'],
};

const SECRET_URL =
  'https://panel.example/api/v1/public/remote-lists/admins.cfg?token=rl_secret_value';

const ACTIVE_TOKEN = {
  id: 'tok-1',
  kind: 'admins',
  label: 'Training server',
  server_id: 'srv-1',
  server_name: 'Training',
  created_at: '2026-10-17T10:00:00.000Z',
  last_fetched_at: '2026-10-18T09:30:00.000Z',
  revoked_at: null,
};

const REVOKED_TOKEN = {
  id: 'tok-2',
  kind: 'bans',
  label: 'Old server',
  server_id: null,
  server_name: null,
  created_at: '2026-10-10T10:00:00.000Z',
  last_fetched_at: null,
  revoked_at: '2026-10-12T10:00:00.000Z',
};

let mePermissions = ME.permissions;
let tokens: unknown[] = [ACTIVE_TOKEN, REVOKED_TOKEN];
let listStatus = 200;
let deleteStatus = 204;

function methodOf(init?: RequestInit): string {
  return (init?.method ?? 'GET').toUpperCase();
}

function installFetch() {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = methodOf(init);
    if (url === '/api/v1/me') {
      return Promise.resolve(
        new Response(JSON.stringify({ ...ME, permissions: mePermissions }), { status: 200 }),
      );
    }
    if (url === '/api/v1/servers') {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              { id: 'srv-1', display_name: 'Training', slug: 'training' },
              { id: 'srv-2', display_name: null, slug: 'main' },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url === '/api/v1/remote-lists/tokens' && method === 'GET') {
      return Promise.resolve(
        listStatus === 200
          ? new Response(JSON.stringify({ tokens }), { status: 200 })
          : new Response('{}', { status: listStatus }),
      );
    }
    if (url === '/api/v1/remote-lists/tokens' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as {
        kind: string;
        label: string;
        server_id?: string;
      };
      return Promise.resolve(
        new Response(
          JSON.stringify({ id: 'tok-new', ...body, token: 'rl_secret_value', url: SECRET_URL }),
          { status: 201 },
        ),
      );
    }
    if (method === 'DELETE') {
      return Promise.resolve(new Response(null, { status: deleteStatus }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function renderPage() {
  const fetchMock = installFetch();
  await act(async () => {
    render(<RemoteListsPage />);
  });
  return fetchMock;
}

function callsWith(fetchMock: ReturnType<typeof vi.fn>, method: string) {
  return fetchMock.mock.calls.filter(
    (call) => methodOf(call[1] as RequestInit | undefined) === method,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mePermissions = ME.permissions;
  tokens = [ACTIVE_TOKEN, REVOKED_TOKEN];
  listStatus = 200;
  deleteStatus = 204;
});

/** Создание — в диалоге «Новая ссылка» (§2.G): открыть его перед заполнением формы. */
function openCreateForm() {
  fireEvent.click(screen.getByRole('button', { name: 'Новая ссылка' }));
}

describe('RemoteListsPage', () => {
  it('lists each token with its kind, label, last fetch and revoked state', async () => {
    await renderPage();
    const table = await screen.findByRole('table', { name: 'Токены списков' });

    const rows = within(table).getAllByRole('row');
    const active = rows.find((row) => within(row).queryByText('Training server'));
    const revoked = rows.find((row) => within(row).queryByText('Old server'));
    expect(within(active as HTMLElement).getByText('Админы')).toBeInTheDocument();
    expect(within(active as HTMLElement).getByText('активен')).toBeInTheDocument();
    expect(
      within(active as HTMLElement).getByRole('button', { name: 'Действия: Training server' }),
    ).toBeEnabled();
    expect(within(active as HTMLElement).getByText('Training')).toBeInTheDocument();
    expect(within(revoked as HTMLElement).getByText('все серверы')).toBeInTheDocument();
    expect(within(revoked as HTMLElement).getByText('Баны')).toBeInTheDocument();
    expect(within(revoked as HTMLElement).getByText('не запрашивался')).toBeInTheDocument();
    expect(within(revoked as HTMLElement).getByText('отозван')).toBeInTheDocument();
    expect(
      within(revoked as HTMLElement).queryByRole('button', { name: /^Действия: / }),
    ).toBeNull();
  });

  it('shows an empty state when no token exists', async () => {
    tokens = [];
    await renderPage();
    expect(await screen.findByText('Токенов пока нет')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('surfaces a failed list load with a retry', async () => {
    listStatus = 500;
    await renderPage();
    expect(await screen.findByText('Не удалось выполнить запрос')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('creates a token for the chosen kind and label and shows the URL with a warning', async () => {
    tokens = [];
    const fetchMock = await renderPage();
    await screen.findByText('Токенов пока нет');
    openCreateForm();

    fireEvent.change(screen.getByLabelText('Список'), { target: { value: 'bans' } });
    fireEvent.change(screen.getByLabelText('Подпись'), { target: { value: '  Main server ' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });

    const post = callsWith(fetchMock, 'POST')[0];
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      kind: 'bans',
      label: 'Main server',
    });
    expect(await screen.findByText(SECRET_URL)).toBeInTheDocument();
    expect(screen.getByText(/повторно она не показывается/)).toBeInTheDocument();
    // The label field is cleared, and the list is reloaded to pick up the new row.
    expect(screen.getByLabelText('Подпись')).toHaveValue('');
    await waitFor(() => expect(callsWith(fetchMock, 'GET').length).toBeGreaterThan(2));
  });

  it('binds the token to the chosen server and leaves server_id out for «Все серверы»', async () => {
    tokens = [];
    const fetchMock = await renderPage();
    await screen.findByText('Токенов пока нет');
    openCreateForm();
    const select = screen.getByLabelText('Сервер');
    expect(
      within(select).getByRole('option', { name: 'Все серверы (общий список)' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(select).getByRole('option', { name: 'main' })).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByLabelText('Подпись'), { target: { value: 'Training' } });
    fireEvent.change(select, { target: { value: 'srv-1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });
    fireEvent.change(screen.getByLabelText('Подпись'), { target: { value: 'Shared' } });
    fireEvent.change(select, { target: { value: '' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });

    const bodies = callsWith(fetchMock, 'POST').map((call) =>
      JSON.parse(String((call[1] as RequestInit).body)),
    );
    expect(bodies).toEqual([
      { kind: 'admins', label: 'Training', server_id: 'srv-1' },
      { kind: 'admins', label: 'Shared' },
    ]);
  });

  it('names the config file the URL goes into', async () => {
    await renderPage();
    await screen.findByRole('table', { name: 'Токены списков' });
    openCreateForm();
    fireEvent.change(screen.getByLabelText('Подпись'), { target: { value: 'Training' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });
    await screen.findByText(SECRET_URL);
    expect(screen.getByText('RemoteAdminListHosts.cfg', { selector: 'span' })).toBeInTheDocument();
  });

  it('copies the URL to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await renderPage();
    await screen.findByRole('table', { name: 'Токены списков' });
    openCreateForm();
    fireEvent.change(screen.getByLabelText('Подпись'), { target: { value: 'Training' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });
    await screen.findByText(SECRET_URL);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Скопировать ссылку' }));
    });

    expect(writeText).toHaveBeenCalledWith(SECRET_URL);
    expect(await screen.findByText('Ссылка скопирована в буфер обмена.')).toBeInTheDocument();
  });

  it('tells the operator to copy by hand when the browser refuses the clipboard', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await renderPage();
    await screen.findByRole('table', { name: 'Токены списков' });
    openCreateForm();
    fireEvent.change(screen.getByLabelText('Подпись'), { target: { value: 'Training' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });
    await screen.findByText(SECRET_URL);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Скопировать ссылку' }));
    });

    expect(await screen.findByText(/Не удалось скопировать/)).toBeInTheDocument();
    expect(screen.getByText(SECRET_URL)).toBeInTheDocument();
  });

  it('forgets the URL once it is dismissed', async () => {
    await renderPage();
    await screen.findByRole('table', { name: 'Токены списков' });
    openCreateForm();
    fireEvent.change(screen.getByLabelText('Подпись'), { target: { value: 'Training' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });
    await screen.findByText(SECRET_URL);

    fireEvent.click(screen.getByRole('button', { name: 'Скрыть ссылку' }));

    expect(screen.queryByText(SECRET_URL)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Скопировать ссылку' })).not.toBeInTheDocument();
  });

  it('refuses to create a token without a label and does not call the API', async () => {
    const fetchMock = await renderPage();
    await screen.findByRole('table', { name: 'Токены списков' });
    openCreateForm();
    fireEvent.change(screen.getByLabelText('Подпись'), { target: { value: '   ' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });

    expect(await screen.findByText(/Укажите подпись/)).toBeInTheDocument();
    expect(callsWith(fetchMock, 'POST')).toHaveLength(0);
  });

  it('asks for confirmation before revoking and revokes only after it', async () => {
    const fetchMock = await renderPage();
    await screen.findByRole('table', { name: 'Токены списков' });

    fireEvent.click(await rowAction('Действия: Training server', 'Отозвать…'));
    const dialog = await screen.findByRole('dialog', { name: 'Отозвать токен' });
    expect(dialog).toHaveTextContent('Training server');
    expect(callsWith(fetchMock, 'DELETE')).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отозвать токен' }));
    });

    const deletes = callsWith(fetchMock, 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(String(deletes[0]?.[0])).toBe('/api/v1/remote-lists/tokens/tok-1');
    expect(await screen.findByText('Токен «Training server» отозван.')).toBeInTheDocument();
  });

  it('revokes nothing when the confirmation is dismissed', async () => {
    const fetchMock = await renderPage();
    await screen.findByRole('table', { name: 'Токены списков' });

    fireEvent.click(await rowAction('Действия: Training server', 'Отозвать…'));
    const dialog = await screen.findByRole('dialog', { name: 'Отозвать токен' });
    await act(async () => {
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement);
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(callsWith(fetchMock, 'DELETE')).toHaveLength(0);
  });

  it('surfaces a failed revoke', async () => {
    deleteStatus = 500;
    await renderPage();
    await screen.findByRole('table', { name: 'Токены списков' });

    fireEvent.click(await rowAction('Действия: Training server', 'Отозвать…'));
    const dialog = await screen.findByRole('dialog', { name: 'Отозвать токен' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отозвать токен' }));
    });

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
  });

  it('shows no form and makes no list request to a user without config:edit', async () => {
    mePermissions = ['server:view'];
    const fetchMock = await renderPage();

    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Создать токен' })).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/remote-lists/')),
    ).toHaveLength(0);
  });
});
