// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const stableParams = new URLSearchParams();
const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: replaceMock })),
  usePathname: vi.fn(() => '/external-bans'),
  useSearchParams: vi.fn(() => stableParams),
}));

import { clearPlayerNames } from '@/lib/data/players';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import { ExternalBansBrowser } from './ExternalBansBrowser';

const BAN = {
  id: 5,
  source_id: 1,
  external_id: 'ext-5',
  steam_id: '76561198000000001',
  eos_id: null,
  player_id: 7,
  reason: 'Читы',
  expires_at: null,
  source_created_at: '2026-12-01T10:00:00Z',
  revoked_at: null,
  active: true,
  created_at: '2026-12-01T10:05:00Z',
  updated_at: '2026-12-01T10:05:00Z',
};

function stub(items: unknown[], mutation: Response = json({ id: 1 }, 201)) {
  const posts: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return Promise.resolve(mutation);
      }
      if (url.startsWith('/api/v1/external-bans'))
        return Promise.resolve(json({ items, next_cursor: null }));
      if (url.startsWith('/api/v1/ban-sources'))
        return Promise.resolve(json({ items: [{ id: 1, name: 'SquadBanList' }] }));
      if (url.startsWith('/api/v1/players/7'))
        return Promise.resolve(json({ id: 7, last_name: 'Иван', names: [] }));
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  return posts;
}

function mount(permissions: string[]) {
  render(
    <MeProvider initialMe={meWith(permissions)}>
      <ExternalBansBrowser />
    </MeProvider>,
  );
}

afterEach(() => {
  cleanup();
  clearPlayerNames();
  vi.unstubAllGlobals();
});

describe('local ban from an external ban', () => {
  it('has no action without bans:write', async () => {
    stub([BAN]);
    mount(['bans:read']);
    await screen.findByText('Читы');
    expect(screen.queryByRole('button', { name: 'Локальный бан' })).not.toBeInTheDocument();
  });

  it('offers it only for an active ban of a known player', async () => {
    stub([
      BAN,
      { ...BAN, id: 6, player_id: null },
      { ...BAN, id: 8, active: false, revoked_at: 'x' },
    ]);
    mount(['bans:read', 'bans:write']);
    await screen.findAllByText('Читы');
    expect(screen.getAllByRole('button', { name: 'Локальный бан' })).toHaveLength(1);
  });

  it('asks first, then POSTs the duration and the reason to the real route', async () => {
    const posts = stub([BAN]);
    mount(['bans:read', 'bans:write']);
    fireEvent.click(await screen.findByRole('button', { name: 'Локальный бан' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/глобальный бан на всех серверах/)).toBeInTheDocument();
    expect(posts).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText('Срок'), { target: { value: '10080' } });
    fireEvent.change(within(dialog).getByLabelText('Причина'), { target: { value: ' обход ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Забанить' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      url: '/api/v1/players/7/external-bans/5/local-ban',
      body: { duration_minutes: 10080, reason: 'обход' },
    });
    expect(await screen.findByText('Локальный бан выдан.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sends an empty body for a permanent ban with the external reason', async () => {
    const posts = stub([BAN]);
    mount(['bans:read', 'bans:write']);
    fireEvent.click(await screen.findByRole('button', { name: 'Локальный бан' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Забанить',
      }),
    );
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({});
  });

  it('shows the mapped text for 409 already_converted and keeps the dialog', async () => {
    stub(
      [BAN],
      json({ code: 'already_converted', message: 'x', details: null, request_id: null }, 409),
    );
    mount(['bans:read', 'bans:write']);
    fireEvent.click(await screen.findByRole('button', { name: 'Локальный бан' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Забанить',
      }),
    );
    expect(
      await screen.findByText('Из этого внешнего бана уже сделан локальный.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows the denial text on a 403 without closing the dialog', async () => {
    stub(
      [BAN],
      json(
        {
          code: 'forbidden',
          message: 'x',
          details: { permission: 'bans:write' },
          request_id: null,
        },
        403,
      ),
    );
    mount(['bans:read', 'bans:write']);
    fireEvent.click(await screen.findByRole('button', { name: 'Локальный бан' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Забанить',
      }),
    );
    expect(await screen.findByText('Недостаточно прав для этого действия.')).toBeInTheDocument();
  });
});
