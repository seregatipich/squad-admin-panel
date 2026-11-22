// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual, use: vi.fn(() => ({ id: 'srv-1' })) };
});
// Кнопки жизненного цикла проверяются в ServerControls.test.tsx.
vi.mock('./ServerControls', () => ({ ServerControls: () => null }));

import SettingsPage from './page';

const SETTINGS = {
  server_id: 'srv-1',
  game_port: 7787,
  query_port: 27165,
  beacon_port: 15000,
  rcon_port: 21114,
  max_players: 80,
  tickrate: 50,
  multihome: null,
  seed_live_at: 60,
  seed_hysteresis: 5,
  archive_logs_to_backup: false,
  memory_high_mb: null,
  memory_max_mb: null,
  pids_limit: null,
};

interface MockOptions {
  settings?: Record<string, unknown>;
  putSettings?: (body: Record<string, unknown>) => Response;
}

/** Any URL the page requests that is not stubbed here rejects, so an unexpected fetch fails loudly. */
function mockFetch(options: MockOptions = {}) {
  const settings = { ...SETTINGS, ...options.settings };
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/api/v1/servers/srv-1' && (!init?.method || init.method === 'GET')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            server: { status: 'stopped', display_name: 'Test', tags: [] },
            settings,
          }),
          { status: 200 },
        ),
      );
    }
    if (url === '/api/v1/me') {
      return Promise.resolve(
        new Response(JSON.stringify({ squad_permissions: [] }), { status: 200 }),
      );
    }
    if (url === '/api/v1/servers/srv-1/rnsquadjs') {
      return Promise.resolve(
        new Response(
          JSON.stringify({ server_id: 'srv-1', mode: 'legacy', cutover: false, status: null }),
          { status: 200 },
        ),
      );
    }
    if (url === '/api/v1/servers/srv-1/settings' && init?.method === 'PUT') {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      if (options.putSettings) return Promise.resolve(options.putSettings(body));
      return Promise.resolve(
        new Response(JSON.stringify({ ...settings, ...body }), { status: 200 }),
      );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url} ${init?.method ?? 'GET'}`));
  });
}

function putBodies(fetchMock: ReturnType<typeof mockFetch>): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'PUT')
    .map(([, init]) => JSON.parse(init?.body as string));
}

async function renderPage() {
  render(<SettingsPage params={Promise.resolve({ id: 'srv-1' })} />);
  await screen.findByText('Ресурсы');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SettingsPage resources section', () => {
  it('shows every limit empty (unlimited) for a server without limits', async () => {
    vi.stubGlobal('fetch', mockFetch());
    await renderPage();

    for (const name of ['Лимит памяти', 'Мягкий лимит памяти', 'Лимит процессов']) {
      const input = screen.getByRole('spinbutton', { name });
      expect(input).toHaveValue(null);
      expect(input).toHaveAttribute('placeholder', 'Без ограничения');
    }
  });

  it('prefills the stored limits', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({ settings: { memory_max_mb: 8192, memory_high_mb: 6144, pids_limit: 2048 } }),
    );
    await renderPage();

    expect(screen.getByRole('spinbutton', { name: 'Лимит памяти' })).toHaveValue(8192);
    expect(screen.getByRole('spinbutton', { name: 'Мягкий лимит памяти' })).toHaveValue(6144);
    expect(screen.getByRole('spinbutton', { name: 'Лимит процессов' })).toHaveValue(2048);
  });

  it('saves only the edited limits as numbers and confirms', async () => {
    const fetchMock = mockFetch();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    await renderPage();

    // Сохранение — общей полосой страницы: без изменений её нет (§1.5).
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
    await user.type(screen.getByRole('spinbutton', { name: 'Лимит памяти' }), '8192');
    await user.type(screen.getByRole('spinbutton', { name: 'Лимит процессов' }), '2048');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(putBodies(fetchMock)).toHaveLength(1));
    expect(putBodies(fetchMock)[0]).toEqual({ memory_max_mb: 8192, pids_limit: 2048 });
    expect(await screen.findByText('Сохранено')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Лимит памяти' })).toHaveValue(8192);
    // Сохранение — общей полосой страницы: без изменений её нет (§1.5).
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
  });

  it('sends null for an emptied field, which removes the limit', async () => {
    const fetchMock = mockFetch({ settings: { pids_limit: 2048 } });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    await renderPage();

    await user.clear(screen.getByRole('spinbutton', { name: 'Лимит процессов' }));
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(putBodies(fetchMock)).toHaveLength(1));
    expect(putBodies(fetchMock)[0]).toEqual({ pids_limit: null });
    expect(await screen.findByText('Сохранено')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Лимит процессов' })).toHaveValue(null);
  });

  it('refuses a value outside the allowed range without calling the API', async () => {
    const fetchMock = mockFetch();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    await renderPage();

    await user.type(screen.getByRole('spinbutton', { name: 'Лимит процессов' }), '10');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(
      await screen.findByText(/«Лимит процессов»: введите целое число от 64 до 32768/),
    ).toBeInTheDocument();
    expect(putBodies(fetchMock)).toHaveLength(0);
  });

  it('refuses a soft limit above the hard limit, also against the stored one', async () => {
    const fetchMock = mockFetch({ settings: { memory_max_mb: 4096 } });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    await renderPage();

    await user.type(screen.getByRole('spinbutton', { name: 'Мягкий лимит памяти' }), '8192');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(
      await screen.findByText('Мягкий лимит памяти не может быть больше жёсткого.'),
    ).toBeInTheDocument();
    expect(putBodies(fetchMock)).toHaveLength(0);
  });

  it('shows the API error and keeps the typed value when the save fails', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        putSettings: () =>
          new Response(
            JSON.stringify({
              error: 'memory_high_exceeds_max',
              message: 'Мягкий лимит выше жёсткого.',
            }),
            { status: 400 },
          ),
      }),
    );
    const user = userEvent.setup();
    await renderPage();

    await user.type(screen.getByRole('spinbutton', { name: 'Лимит памяти' }), '4096');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Мягкий лимит выше жёсткого.')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Лимит памяти' })).toHaveValue(4096);
    expect(screen.queryByText('Сохранено')).not.toBeInTheDocument();
  });
});
