// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/users'),
  useSearchParams: vi.fn(() => nav.params),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));

import { UsersBrowser } from './UsersBrowser';

const ROLES = [
  {
    id: 'r-owner',
    name: 'Owner',
    color: '#FF0000',
    is_system_role: true,
    panel_access: true,
    squad_permissions: [],
    assigned_users_count: 1,
  },
  {
    id: 'r-mod',
    name: 'Moderator',
    color: 'teal',
    is_system_role: false,
    panel_access: false,
    squad_permissions: ['canseeadminchat'],
    assigned_users_count: 2,
  },
  {
    id: 'r-vip',
    name: 'VIP',
    color: 'amber',
    is_system_role: false,
    panel_access: false,
    squad_permissions: ['reserve'],
    assigned_users_count: 5,
  },
];

function row(id: string, name: string, roleId: string, lastSeen: string) {
  const role = ROLES.find((r) => r.id === roleId);
  return {
    id,
    steam_id64: `765611980000${id.length}`,
    canonical_name: name,
    last_seen_at: lastSeen,
    role: { id: roleId, name: role?.name, color: role?.color, is_system_role: false },
    role_expires_at: null,
    role_comment: null,
    discord_linked: false,
  };
}

const BY_ROLE: Record<string, unknown[]> = {
  'r-owner': [row('p-owner', 'Хозяин', 'r-owner', '2026-11-20T10:00:00Z')],
  'r-mod': [row('p-mod', 'Модер', 'r-mod', '2026-11-21T10:00:00Z')],
  'r-vip': [row('p-vip', 'Донатер', 'r-vip', '2026-11-22T10:00:00Z')],
};

function stub(permissions: string[] = ['user:manage_roles', 'role:view']) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      const parsed = new URL(url, 'http://test');
      const roleId = parsed.searchParams.get('role_id');
      if (url.startsWith('/api/v1/users')) {
        const body = roleId ? (BY_ROLE[roleId] ?? []) : Object.values(BY_ROLE).flat();
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }
      if (url.startsWith('/api/v1/role-assignments')) {
        const body = roleId === 'r-vip' ? BY_ROLE['r-vip'] : [];
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'x-total-count': String(body?.length ?? 0) },
          }),
        );
      }
      if (url.startsWith('/api/v1/me')) {
        return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
      }
      if (url.startsWith('/api/v1/roles')) {
        return Promise.resolve(new Response(JSON.stringify(ROLES), { status: 200 }));
      }
      if (url.startsWith('/api/v1/players/') && init?.method === 'PUT') {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url.startsWith('/api/v1/players?q=')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: 'p-new',
                  steam_id64: '76561198000099999',
                  canonical_name: 'Новичок',
                  eos_id: null,
                  last_seen_at: null,
                  clan_id: null,
                  clan_name: null,
                },
              ],
              total: 1,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }),
  );
  return calls;
}

const usersCalls = (calls: { url: string }[]) =>
  calls.map((c) => c.url).filter((url) => url.startsWith('/api/v1/users'));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  nav.params = new URLSearchParams();
});

describe('«Роли игроков»: сегменты (§4b.1, §4b.2)', () => {
  it('counts segments from the roles and loads «Все» with one request, as before', async () => {
    const calls = stub();
    render(<UsersBrowser />);

    expect(await screen.findByText('Донатер')).toBeInTheDocument();
    const tabs = screen.getByRole('tablist', { name: 'Сегмент' });
    expect(within(tabs).getByRole('tab', { name: /Персонал\s*3/ })).toBeInTheDocument();
    expect(within(tabs).getByRole('tab', { name: /VIP\s*5/ })).toBeInTheDocument();
    expect(within(tabs).getByRole('tab', { name: /Все\s*8/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(usersCalls(calls)).toEqual(['/api/v1/users']);
  });

  it('loads the staff segment with one parallel request per role and merges them', async () => {
    const calls = stub();
    render(<UsersBrowser />);
    await screen.findByText('Донатер');

    fireEvent.click(screen.getByRole('tab', { name: /Персонал/ }));

    await waitFor(() => expect(screen.queryByText('Донатер')).not.toBeInTheDocument());
    const names = screen.getAllByRole('link', { name: /Модер|Хозяин/ }).map((a) => a.textContent);
    // Newest «Был(а)» first across both roles.
    expect(names).toEqual(['Модер', 'Хозяин']);
    expect(usersCalls(calls).slice(-2).sort()).toEqual([
      '/api/v1/users?role_id=r-mod',
      '/api/v1/users?role_id=r-owner',
    ]);
  });

  it('opens on the segment and filters from the address (the /vips redirect)', async () => {
    nav.params = new URLSearchParams('segment=vip&expiring_soon=true');
    const calls = stub();
    render(<UsersBrowser />);

    expect(await screen.findByText('Донатер')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /VIP/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /Истекают скоро/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      calls.some((c) => c.url === '/api/v1/role-assignments?expiring_soon=true&role_id=r-vip'),
    ).toBe(true);
    expect(usersCalls(calls)).toEqual([]);
  });

  it('draws roles as badges on the role tokens, custom HEX as is', async () => {
    stub();
    render(<UsersBrowser />);
    await screen.findByText('Донатер');

    const vip = screen.getByText('VIP', { selector: '[data-slot="role-badge"] span' });
    expect(vip.closest('[data-slot="role-badge"]')).toHaveStyle({
      '--role': 'var(--color-role-amber)',
    });
    const owner = screen.getByText('Owner', { selector: '[data-slot="role-badge"] span' });
    expect(owner.closest('[data-slot="role-badge"]')).toHaveStyle({ '--role': '#FF0000' });
  });
});

describe('«Назначить роль» (§2.F, §4b.6)', () => {
  it('shows Owner as unavailable and sends a quick 7-day expiry through the same request', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-22T12:00:00Z') });
    try {
      const calls = stub();
      render(<UsersBrowser />);
      fireEvent.click(await screen.findByRole('button', { name: 'Назначить роль' }));
      const dialog = await screen.findByRole('dialog', { name: 'Назначить роль' });

      fireEvent.change(within(dialog).getByPlaceholderText('ник или SteamID64'), {
        target: { value: 'Нов' },
      });
      fireEvent.click(await within(dialog).findByRole('button', { name: /Новичок/ }));

      expect(await within(dialog).findByRole('radio', { name: /Owner/ })).toBeDisabled();
      fireEvent.click(within(dialog).getByRole('radio', { name: /VIP/ }));
      fireEvent.click(within(dialog).getByRole('tab', { name: '7 дн.' }));
      expect(within(dialog).getByText('До 29.11.2026 включительно')).toHaveAttribute(
        'title',
        'До 29/11/2026 включительно (UTC)',
      );

      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Назначить VIP' }));
      });
      const put = calls.find((c) => c.init?.method === 'PUT');
      expect(put?.url).toBe('/api/v1/players/p-new/role');
      expect(JSON.parse(String(put?.init?.body))).toEqual({
        role_id: 'r-vip',
        expires_at: '2026-11-29T23:59:59.999Z',
        comment: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('prefills the player from the row menu «Назначить другую роль…»', async () => {
    stub();
    render(<UsersBrowser />);
    const trigger = await screen.findByRole('button', { name: 'Действия: Донатер' });
    await act(async () => {
      fireEvent.click(trigger);
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Назначить другую роль…' }));

    const dialog = await screen.findByRole('dialog', { name: 'Назначить роль' });
    expect(within(dialog).getByText('Донатер')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Выбрать другого игрока' })).toBeVisible();
  });
});
