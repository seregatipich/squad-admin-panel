// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import TokensPage from './page';

const ME = {
  steam_id64: '76561198000000001',
  canonical_name: 'Alpha',
  permissions: ['role:view', 'server:view', 'api_token:create'],
};

let mePermissions = ME.permissions;

const ACTIVE_TOKEN = {
  id: 'tok-1',
  name: 'CI runner',
  scopes: ['server:view'],
  last_used_at: null,
  created_at: '2026-07-20T00:00:00.000Z',
  revoked_at: null,
};

let tokens: unknown[] = [ACTIVE_TOKEN];
let deleteStatus = 200;

function installFetch() {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'DELETE') {
      return Promise.resolve(new Response('{}', { status: deleteStatus }));
    }
    if (url === '/api/v1/me/tokens' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'tok-new',
            name: body.name,
            scopes: body.scopes,
            last_used_at: null,
            created_at: '2026-07-24T00:00:00.000Z',
            revoked_at: null,
            plaintext: 'sqp_secret_value',
          }),
          { status: 201 },
        ),
      );
    }
    if (url === '/api/v1/me') {
      return Promise.resolve(
        new Response(JSON.stringify({ ...ME, permissions: mePermissions }), { status: 200 }),
      );
    }
    if (url === '/api/v1/me/tokens') {
      return Promise.resolve(new Response(JSON.stringify(tokens), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function renderPage() {
  const fetchMock = installFetch();
  await act(async () => {
    render(<TokensPage />);
  });
  return fetchMock;
}

function deleteCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(
    (call) => ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'DELETE',
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  tokens = [ACTIVE_TOKEN];
  deleteStatus = 200;
  mePermissions = ME.permissions;
});

describe('TokensPage', () => {
  it('lists the existing tokens with their scopes and status', async () => {
    await renderPage();
    expect(await screen.findByText('CI runner')).toBeInTheDocument();
    expect(screen.getByText('активен')).toBeInTheDocument();
    expect(
      within(screen.getByRole('table', { name: 'API-токены' })).getByText('server:view'),
    ).toBeInTheDocument();
  });

  it('shows an empty state when no token has been issued', async () => {
    tokens = [];
    await renderPage();
    expect(await screen.findByText('Токенов пока нет')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'API-токены' })).not.toBeInTheDocument();
  });

  it('leads the empty state to the create form (§1.6)', async () => {
    tokens = [];
    await renderPage();
    await screen.findByText('Токенов пока нет');
    // Кнопка пустого состояния — последняя из двух «Новый токен» (первая — в шапке).
    const [, emptyAction] = await screen.findAllByRole('button', { name: 'Новый токен' });
    fireEvent.click(emptyAction as HTMLElement);
    expect(screen.getByLabelText('Имя')).toHaveFocus();
  });

  it('creates a token with the selected scopes and shows the secret once', async () => {
    tokens = [];
    const fetchMock = await renderPage();
    await screen.findByText('Токенов пока нет');

    fireEvent.click(screen.getAllByRole('button', { name: 'Новый токен' })[0] as HTMLElement);
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Discord bot' } });
    fireEvent.click(screen.getByRole('button', { name: /^Роли/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /role:view/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });

    const post = fetchMock.mock.calls.find(
      (call) => ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'POST',
    );
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      name: 'Discord bot',
      scopes: ['role:view'],
    });
    expect(await screen.findByText('sqp_secret_value')).toBeInTheDocument();
  });

  it('hides the create form from a user without api_token:create, which the API would answer with 403', async () => {
    mePermissions = ['role:view', 'server:view'];
    await renderPage();
    expect(await screen.findByText('CI runner')).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: 'Новый токен' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Имя')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /role:view/ })).not.toBeInTheDocument();
    expect(screen.getByText('api_token:create')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Отозвать' })).toBeInTheDocument();
  });

  it('refuses to create a token without a name and does not call the API', async () => {
    const fetchMock = await renderPage();
    await screen.findByText('CI runner');

    fireEvent.click(screen.getByRole('button', { name: 'Новый токен' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });

    expect(await screen.findByText('Укажите имя токена.')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(
        (call) => ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'POST',
      ),
    ).toHaveLength(0);
  });

  it('asks for confirmation before revoking a token', async () => {
    const fetchMock = await renderPage();
    await screen.findByText('CI runner');

    fireEvent.click(screen.getByRole('button', { name: 'Отозвать' }));

    const dialog = await screen.findByRole('dialog', { name: 'Отозвать токен' });
    expect(dialog).toHaveTextContent('CI runner');
    expect(deleteCalls(fetchMock)).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отозвать токен' }));
    });

    const calls = deleteCalls(fetchMock);
    expect(calls).toHaveLength(1);
    expect(String(calls[0]![0])).toBe('/api/v1/me/tokens/tok-1');
    expect(await screen.findByText('отозван')).toBeInTheDocument();
    expect(screen.getByText('Токен отозван.')).toBeInTheDocument();
  });

  it('revokes nothing when the confirmation is dismissed', async () => {
    const fetchMock = await renderPage();
    await screen.findByText('CI runner');

    fireEvent.click(screen.getByRole('button', { name: 'Отозвать' }));
    const dialog = await screen.findByRole('dialog', { name: 'Отозвать токен' });
    await act(async () => {
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0]!);
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleteCalls(fetchMock)).toHaveLength(0);
    expect(screen.getByText('активен')).toBeInTheDocument();
  });

  it('surfaces a failed revoke request', async () => {
    deleteStatus = 500;
    await renderPage();
    await screen.findByText('CI runner');

    fireEvent.click(screen.getByRole('button', { name: 'Отозвать' }));
    const dialog = await screen.findByRole('dialog', { name: 'Отозвать токен' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отозвать токен' }));
    });

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
  });

  it('explains too_many_active_tokens in Russian instead of printing the API code', async () => {
    const fetchMock = await renderPage();
    await screen.findByText('CI runner');
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: 'too_many_active_tokens' }), { status: 409 }),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Новый токен' }));
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'ещё один' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать токен' }));
    });

    expect(await screen.findByText(/Слишком много активных токенов/)).toBeInTheDocument();
    expect(screen.queryByText(/too_many_active_tokens/)).not.toBeInTheDocument();
  });

  it('does not poll while the tab is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = await renderPage();
      await screen.findByText('CI runner');
      const callsAfterMount = fetchMock.mock.calls.length;

      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('hidden');
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(fetchMock.mock.calls.length).toBe(callsAfterMount);

      visibility.mockReturnValue('visible');
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterMount);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a poll response that was requested before the token was revoked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = await renderPage();
      await screen.findByText('CI runner');

      // The poll's token-list request stays pending until after the revoke.
      const original = fetchMock.getMockImplementation() as (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => Promise<Response>;
      let releaseStalePoll: () => void = () => {};
      fetchMock.mockImplementation((input, init) => {
        if (String(input) === '/api/v1/me/tokens' && !init?.method) {
          return new Promise<Response>((resolve) => {
            releaseStalePoll = () =>
              resolve(new Response(JSON.stringify([ACTIVE_TOKEN]), { status: 200 }));
          });
        }
        return original(input, init);
      });
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });

      fireEvent.click(screen.getByRole('button', { name: 'Отозвать' }));
      const dialog = await screen.findByRole('dialog', { name: 'Отозвать токен' });
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Отозвать токен' }));
      });
      expect(await screen.findByText('отозван')).toBeInTheDocument();

      await act(async () => {
        releaseStalePoll();
      });
      expect(screen.getByText('отозван')).toBeInTheDocument();
      expect(screen.queryByText('активен')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
