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

describe('SettingsPage — разделы и одна полоса сохранения (§2.B, §1.5)', () => {
  it('lists the sections in the left navigator with the danger zone last', async () => {
    vi.stubGlobal('fetch', mockFetch());
    await renderPage();
    const nav = screen.getByRole('navigation', { name: 'Разделы настроек сервера' });
    expect(Array.from(nav.querySelectorAll('a')).map((link) => link.textContent)).toEqual([
      'Подключение',
      'Логи и конфиги',
      'Игра',
      'Админы и баны',
      'Теги',
      'Опасная зона',
    ]);
    const sections = Array.from(document.querySelectorAll('[data-settings-section]')).map(
      (section) => section.getAttribute('data-settings-section'),
    );
    expect(sections.at(-1)).toBe('danger');
  });

  it('highlights the clicked section even when it cannot reach the top of the window (recheck Н1)', async () => {
    vi.stubGlobal('fetch', mockFetch());
    await renderPage();
    const nav = screen.getByRole('navigation', { name: 'Разделы настроек сервера' });
    const danger = Array.from(nav.querySelectorAll('a')).find(
      (link) => link.textContent === 'Опасная зона',
    ) as HTMLAnchorElement;
    await userEvent.click(danger);
    await waitFor(() => expect(danger.getAttribute('aria-current')).toBe('location'));
  });

  it('highlights the section under the reading line, not the tall one above it (W1-style scroll-spy)', async () => {
    vi.stubGlobal('fetch', mockFetch());
    await renderPage();
    // Окно 900px: «Подключение» уехало вверх, «Логи и конфиги» начинается на 200px — выше линии чтения.
    const tops: Record<string, number> = { connection: -1200, logs: 200, game: 1400 };
    for (const section of document.querySelectorAll<HTMLElement>('[data-settings-section]')) {
      const top = tops[section.dataset.settingsSection ?? ''] ?? 3000;
      section.getBoundingClientRect = () => ({ top, bottom: top + 600 }) as DOMRect;
    }
    vi.stubGlobal('innerHeight', 900);
    window.dispatchEvent(new Event('scroll'));
    const nav = screen.getByRole('navigation', { name: 'Разделы настроек сервера' });
    const logs = Array.from(nav.querySelectorAll('a')).find(
      (link) => link.textContent === 'Логи и конфиги',
    ) as HTMLAnchorElement;
    await waitFor(() => expect(logs.getAttribute('aria-current')).toBe('location'));
  });

  it('collects edits of several cards into one bar and saves them with the same requests', async () => {
    const fetchMock = mockFetch();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    await renderPage();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();

    await user.clear(screen.getByRole('spinbutton', { name: 'Максимум игроков' }));
    await user.type(screen.getByRole('spinbutton', { name: 'Максимум игроков' }), '64');
    await user.type(screen.getByRole('spinbutton', { name: 'Лимит процессов' }), '2048');
    expect(screen.getByText('Несохранённые изменения · Игра, Ресурсы')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(putBodies(fetchMock)).toHaveLength(2));
    expect(putBodies(fetchMock)).toEqual(
      expect.arrayContaining([{ max_players: 64 }, { pids_limit: 2048 }]),
    );
  });

  it('drops the bar when a field is typed back to the saved value', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const user = userEvent.setup();
    await renderPage();
    const input = screen.getByRole('spinbutton', { name: 'Тикрейт' });
    await user.clear(input);
    await user.type(input, '40');
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, '50');
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
  });

  it('renders the bar after the sections row, not as a column of it (recheck NB1)', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const user = userEvent.setup();
    await renderPage();
    const input = screen.getByRole('spinbutton', { name: 'Тикрейт' });
    await user.clear(input);
    await user.type(input, '40');
    const bar = screen.getByText(/Несохранённые изменения/).closest('output');
    const row = document.querySelector('[data-slot="settings-row"]');
    expect(bar).not.toBeNull();
    expect(row).not.toBeNull();
    expect(row?.contains(bar as Node)).toBe(false);
    expect(bar?.previousElementSibling).toBe(row);
    expect(row?.className).not.toMatch(/items-start/);
  });
});
