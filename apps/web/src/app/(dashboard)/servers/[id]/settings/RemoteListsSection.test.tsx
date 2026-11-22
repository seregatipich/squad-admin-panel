// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteListsSection, type ServerRemoteLists } from './RemoteListsSection';
import { byTextContent } from './textContent';

const URL_PATH = '/api/v1/servers/srv-1/remote-lists';

const IDLE: ServerRemoteLists = {
  admins_via_remote_list: false,
  bans_via_remote_list: false,
  admins: { token_count: 1, last_fetched_at: '2026-10-21T10:00:00.000Z', pulling: true },
  bans: { token_count: 1, last_fetched_at: '2026-10-21T09:00:00.000Z', pulling: true },
};

let permissions: string[];
let state: ServerRemoteLists;
let calls: Array<{ method: string; url: string; body?: unknown }>;

function installFetch() {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const json = (payload: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(payload), { status }));
      if (url === '/api/v1/me') return json({ permissions });
      if (url === URL_PATH && method === 'GET') return json(state);
      if (url === URL_PATH && method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as Partial<ServerRemoteLists>;
        state = { ...state, ...body };
        return json(state);
      }
      return json({ error: 'not_found' }, 404);
    }),
  );
}

beforeEach(() => {
  permissions = ['config:view', 'config:edit'];
  state = structuredClone(IDLE);
  installFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderSection() {
  await act(async () => {
    render(<RemoteListsSection serverId="srv-1" />);
  });
}

const ADMINS_SWITCH = 'Не писать Admins.cfg (сервер сам скачивает список админов)';
const BANS_SWITCH = 'Баны через список панели вместо AdminBan';

describe('RemoteListsSection', () => {
  it('shows both switches off by default with the pulling state', async () => {
    await renderSection();
    expect(await screen.findByRole('switch', { name: ADMINS_SWITCH })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByRole('switch', { name: BANS_SWITCH })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getAllByText('скачивает')).toHaveLength(2);
    expect(screen.queryByText(/Переключатель включён, но сервер не скачивает/)).toBeNull();
  });

  it('states the match-start risk next to the bans switch', async () => {
    await renderSection();
    await screen.findByRole('switch', { name: BANS_SWITCH });
    expect(screen.getByText(/загрузит 0 банов/, { selector: 'p' })).toBeInTheDocument();
  });

  it('turns the admins switch on at once, without a confirmation', async () => {
    await renderSection();
    await act(async () => {
      fireEvent.click(await screen.findByRole('switch', { name: ADMINS_SWITCH }));
    });
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([
      { method: 'PUT', url: URL_PATH, body: { admins_via_remote_list: true } },
    ]);
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: ADMINS_SWITCH })).toHaveAttribute(
        'aria-checked',
        'true',
      ),
    );
  });

  it('asks for confirmation before enabling the bans switch and sends nothing until confirmed', async () => {
    await renderSection();
    await act(async () => {
      fireEvent.click(await screen.findByRole('switch', { name: BANS_SWITCH }));
    });
    const dialog = await screen.findByRole('dialog', { name: 'Включить баны через список панели' });
    expect(within(dialog).getByText(/загрузит 0 банов/)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Включить' }));
    });
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([
      { method: 'PUT', url: URL_PATH, body: { bans_via_remote_list: true } },
    ]);
  });

  it('sends nothing when the confirmation is cancelled', async () => {
    await renderSection();
    await act(async () => {
      fireEvent.click(await screen.findByRole('switch', { name: BANS_SWITCH }));
    });
    const dialog = await screen.findByRole('dialog', { name: 'Включить баны через список панели' });
    await act(async () => {
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement);
    });
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    expect(screen.getByRole('switch', { name: BANS_SWITCH })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('turns the bans switch off without a confirmation', async () => {
    state = { ...state, bans_via_remote_list: true };
    await renderSection();
    await act(async () => {
      fireEvent.click(await screen.findByRole('switch', { name: BANS_SWITCH }));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([
      { method: 'PUT', url: URL_PATH, body: { bans_via_remote_list: false } },
    ]);
  });

  it('warns when a switch is on but the server does not pull the list', async () => {
    state = {
      ...state,
      bans_via_remote_list: true,
      bans: { token_count: 1, last_fetched_at: null, pulling: false },
    };
    await renderSection();
    expect(
      await screen.findByText('Переключатель включён, но сервер не скачивает список'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(byTextContent(/по-прежнему использует AdminBan и пишет Bans\.cfg/)),
    ).toBeInTheDocument();
    expect(screen.getByText(/не запрашивался/)).toBeInTheDocument();
  });

  it('tells the operator to bind a token when none is bound to the server', async () => {
    state = { ...state, admins: { token_count: 0, last_fetched_at: null, pulling: false } };
    await renderSection();
    expect(await screen.findByText(/Нет токена, привязанного к этому серверу/)).toBeInTheDocument();
  });

  it('surfaces a failed save', async () => {
    await renderSection();
    const switchEl = await screen.findByRole('switch', { name: ADMINS_SWITCH });
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'boom' }), { status: 500 })),
      ),
    );
    await act(async () => {
      fireEvent.click(switchEl);
    });
    expect(await screen.findByText('Не удалось выполнить запрос')).toBeInTheDocument();
  });

  it('shows no access and makes no list request without config:edit', async () => {
    permissions = ['server:view'];
    await renderSection();
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(calls.some((c) => c.url === URL_PATH)).toBe(false);
  });
});
