// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ClansPage from './page';

/** garnison-backend `Page<ClanDto>`. */
const CLANS_RESPONSE = {
  items: [
    {
      id: 1,
      tag: 'ALF',
      name: 'Альфа',
      source: 'panel',
      priority_expires_at: null,
      member_count: 3,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    },
  ],
  next_cursor: null,
};

function mockFetch(canManageClans: boolean) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/clans')) {
      return Promise.resolve(new Response(JSON.stringify(CLANS_RESPONSE), { status: 200 }));
    }
    if (url.startsWith('/api/v1/servers')) {
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }
    if (url.startsWith('/api/v1/me')) {
      return Promise.resolve(
        new Response(JSON.stringify({ can_manage_clans: canManageClans }), { status: 200 }),
      );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ClansPage', () => {
  it('is a valid React component', () => {
    expect(ClansPage).toBeDefined();
    expect(typeof ClansPage).toBe('function');
  });

  it('renders the clan directory with a priority badge', async () => {
    vi.stubGlobal('fetch', mockFetch(false));
    render(<ClansPage />);
    expect(await screen.findByText('Альфа')).toBeInTheDocument();
    expect(screen.getByText('Бессрочно')).toBeInTheDocument();
  });

  it('asks GET /clans only for limit, the cursor query garnison-backend accepts', async () => {
    const fetchSpy = mockFetch(false);
    vi.stubGlobal('fetch', fetchSpy);
    render(<ClansPage />);
    await screen.findByText('Альфа');

    const clanUrls = fetchSpy.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.startsWith('/api/v1/clans'));
    expect(clanUrls).toEqual(['/api/v1/clans?limit=100']);
  });

  it('loads the next page by cursor and appends it', async () => {
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/clans?limit=100') {
        return Promise.resolve(
          new Response(JSON.stringify({ ...CLANS_RESPONSE, next_cursor: 'c2' }), { status: 200 }),
        );
      }
      if (url === '/api/v1/clans?limit=100&cursor=c2') {
        const next = { ...CLANS_RESPONSE.items[0], id: 2, tag: 'BRV', name: 'Браво' };
        return Promise.resolve(
          new Response(JSON.stringify({ items: [next], next_cursor: null }), { status: 200 }),
        );
      }
      return mockFetch(false)(input);
    });
    vi.stubGlobal('fetch', fetchSpy);
    render(<ClansPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Показать ещё' }));

    expect(await screen.findByText('Браво')).toBeInTheDocument();
    expect(screen.getByText('Альфа')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();
  });

  it('hides the create button without can_manage_clans', async () => {
    vi.stubGlobal('fetch', mockFetch(false));
    render(<ClansPage />);
    await screen.findByText('Альфа');
    expect(screen.queryByRole('button', { name: 'Создать клан' })).not.toBeInTheDocument();
  });

  it('shows the create button with can_manage_clans', async () => {
    vi.stubGlobal('fetch', mockFetch(true));
    render(<ClansPage />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Создать клан' })).toBeInTheDocument();
    });
  });

  it('does not claim no clans exist when the load fails (#525)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/v1/clans')) {
          return Promise.resolve(new Response('fail', { status: 500 }));
        }
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        if (url.startsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ can_manage_clans: false }), { status: 200 }),
          );
        }
        return Promise.reject(new Error(`unexpected fetch: ${url}`));
      }),
    );
    render(<ClansPage />);
    expect(await screen.findByText('Не удалось загрузить кланы')).toBeInTheDocument();
    expect(screen.queryByText('Кланы ещё не созданы')).not.toBeInTheDocument();
  });

  it('resets the create-clan form on close instead of keeping stale input (#526)', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', mockFetch(true));
    render(<ClansPage />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Создать клан' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Создать клан' }));
    const nameInput = await screen.findByLabelText('Название');
    await user.type(nameInput, 'Черновик');
    expect(nameInput).toHaveValue('Черновик');

    await user.click(screen.getByRole('button', { name: 'Отмена' }));
    await user.click(screen.getByRole('button', { name: 'Создать клан' }));
    const reopenedInput = await screen.findByLabelText('Название');
    expect(reopenedInput).toHaveValue('');
  });
  describe('create-clan modal', () => {
    function createFetch(createResponse: () => Promise<Response>) {
      const base = mockFetch(true);
      return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') return createResponse();
        return base(input);
      });
    }

    async function openFilledModal(name: string) {
      const user = userEvent.setup();
      render(<ClansPage />);
      await user.click(await screen.findByRole('button', { name: 'Создать клан' }));
      await user.type(await screen.findByLabelText('Название'), name);
      return screen.getByLabelText('Название').closest('form') as HTMLFormElement;
    }

    it('creates the clan once when the form is submitted again while the request is in flight', async () => {
      const fetchMock = createFetch(() => new Promise<Response>(() => {}));
      vi.stubGlobal('fetch', fetchMock);
      const form = await openFilledModal('Бета');

      fireEvent.submit(form);
      fireEvent.submit(form);

      await waitFor(() =>
        expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1),
      );
    });

    it('explains a taken name in Russian instead of showing the raw API code', async () => {
      vi.stubGlobal(
        'fetch',
        createFetch(() =>
          Promise.resolve(
            new Response(JSON.stringify({ error: 'clan_name_taken' }), { status: 409 }),
          ),
        ),
      );
      const form = await openFilledModal('Альфа');

      fireEvent.submit(form);

      expect(
        await screen.findByText('Не удалось создать клан: название уже занято'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/clan_name_taken/)).not.toBeInTheDocument();
    });
  });
});
