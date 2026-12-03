// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import RemoteListsPage from './page';

const CFG = {
  server_id: 's1',
  block: 'Group=Admin:kick\nAdmin=7656:Admin',
  sha256: 'abc123',
  synced_sha256: 'abc123',
  synced_at: '2026-12-01T10:00:00Z',
  in_sync: true,
  last_admins_fetch_at: null,
  last_bans_fetch_at: '2026-12-02T10:00:00Z',
  drift: null,
};

function stub(cfg: Response = json(CFG), mutation: Response = new Response(null, { status: 204 })) {
  const calls: Array<{ url: string; method: string }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method });
      if (method !== 'GET') return Promise.resolve(mutation);
      if (url.includes('admins-cfg')) return Promise.resolve(cfg);
      return Promise.resolve(json({ items: [{ id: 's1', name: 'Alpha' }], next_cursor: null }));
    }),
  );
  return calls;
}

function mount(permissions = ['servers:read', 'servers:manage']) {
  render(
    <MeProvider initialMe={meWith(permissions)}>
      <RemoteListsPage />
    </MeProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('remote lists page', () => {
  it('shows the Admins.cfg state of the first server and the link templates', async () => {
    const calls = stub();
    mount();
    expect(await screen.findByText('Файл актуален')).toBeInTheDocument();
    expect(screen.getByText(/Admin=7656:Admin/)).toBeInTheDocument();
    expect(screen.getByText('ещё не скачивала')).toBeInTheDocument();
    expect(screen.getByText(/\/api\/v1\/game\/\{key\}\/bans\.cfg/)).toBeInTheDocument();
    expect(screen.getByText(/\/api\/v1\/game\/\{key\}\/admins\.cfg/)).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/v1/servers/s1/admins-cfg')).toBe(true);
  });

  it('flags a file that differs and shows drift', async () => {
    stub(json({ ...CFG, in_sync: false, drift: { disk: ['changed'] } }));
    mount();
    expect(await screen.findByText('Файл отличается от ожидаемого')).toBeInTheDocument();
    expect(screen.getByText('Есть расхождения')).toBeInTheDocument();
  });

  it('copies a link', async () => {
    stub();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Копировать ссылку bans.cfg' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/game/{key}/bans.cfg')),
    );
  });

  it('rotates the key only after a confirmation that warns about the old link', async () => {
    const calls = stub();
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Выпустить новый ключ' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Старые ссылки .* перестанут работать/)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Выпустить ключ' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST')).toEqual([
        { url: '/api/v1/servers/s1/list-key', method: 'POST' },
      ]),
    );
    expect(await screen.findByText(/Ключ обновлён/)).toBeInTheDocument();
  });

  it('hints that the game server gets the new key by itself', async () => {
    stub();
    mount();
    expect(await screen.findByText(/получает новый ключ автоматически/)).toBeInTheDocument();
  });

  it('has no rotation without servers:manage', async () => {
    stub();
    mount(['servers:read']);
    await screen.findByText('Файл актуален');
    expect(screen.queryByRole('button', { name: 'Выпустить новый ключ' })).not.toBeInTheDocument();
  });

  it('drops the rotation control after a 403', async () => {
    stub(
      json(CFG),
      json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'servers:manage' },
          request_id: null,
        },
        403,
      ),
    );
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Выпустить новый ключ' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Выпустить ключ' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Выпустить новый ключ' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('explains a missing servers:read', async () => {
    stub(
      json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'servers:read' },
          request_id: null,
        },
        403,
      ),
    );
    mount([]);
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
  });
});
