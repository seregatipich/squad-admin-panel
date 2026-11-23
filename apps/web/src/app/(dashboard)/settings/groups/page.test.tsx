// @vitest-environment happy-dom
import { buildManagedSegmentBody } from '@squad/shared-config/admins-config';
import { SQUAD_PERMISSIONS } from '@squad/shared-config/squad-permissions';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/settings/groups'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/components/RoleColorDot', () => ({ RoleColorDot: () => null }));

import { deferred } from '@/test-support';
import GroupsPage from './page';

interface RoleFixture {
  id: string;
  name: string;
  squad_permissions: string[];
  assigned_users_count?: number;
  is_system_role?: boolean;
  panel_access?: boolean;
  can_view_ips?: boolean;
  can_manage_infrastructure?: boolean;
  can_manage_media?: boolean;
  combat_view?: boolean;
  explicit_permissions?: boolean;
  panel_permissions?: string[];
  etag?: string;
}

function makeRole(f: RoleFixture) {
  return {
    id: f.id,
    name: f.name,
    color: '#737373',
    description: null,
    is_system_role: f.is_system_role ?? false,
    panel_access: f.panel_access ?? false,
    can_view_ips: f.can_view_ips ?? false,
    can_assign_roles: false,
    can_edit_roles: false,
    can_manage_ban_sources: false,
    can_manage_clans: false,
    can_manage_infrastructure: f.can_manage_infrastructure ?? false,
    can_manage_integrations: false,
    can_manage_media: f.can_manage_media ?? false,
    combat_view: f.combat_view ?? true,
    squad_permissions: f.squad_permissions,
    explicit_permissions: f.explicit_permissions ?? false,
    panel_permissions: f.panel_permissions ?? [],
    assigned_users_count: f.assigned_users_count ?? 0,
    etag: f.etag ?? `etag-${f.id}`,
  };
}

const ALL_PERMS = ['role:create', 'role:edit', 'role:delete'];

/**
 * Mock fetch that serves GET /api/v1/roles and /api/v1/me, and records the
 * body of any POST /api/v1/roles (role creation) via `onPost`.
 */
function stubFetch(opts: {
  roles: ReturnType<typeof makeRole>[];
  permissions?: string[];
  onPost?: (body: Record<string, unknown>) => void;
  onPut?: (body: Record<string, unknown>) => void;
  onDelete?: (url: string) => void;
}) {
  const perms = opts.permissions ?? ALL_PERMS;
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.endsWith('/api/v1/me')) {
      return Promise.resolve(new Response(JSON.stringify({ permissions: perms }), { status: 200 }));
    }
    if (url.endsWith('/api/v1/roles') && method === 'GET') {
      return Promise.resolve(new Response(JSON.stringify(opts.roles), { status: 200 }));
    }
    if (url.endsWith('/api/v1/roles') && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      opts.onPost?.(body);
      return Promise.resolve(
        new Response(
          JSON.stringify(
            makeRole({
              id: 'new',
              name: String(body.name),
              squad_permissions: (body.squad_permissions as string[]) ?? [],
            }),
          ),
          {
            status: 200,
          },
        ),
      );
    }
    const roleMatch = /\/api\/v1\/roles\/([^/]+)$/.exec(url);
    if (roleMatch && method === 'PUT') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      opts.onPut?.(body);
      const current = opts.roles.find((r) => r.id === roleMatch[1]) ?? opts.roles[0];
      return Promise.resolve(
        new Response(JSON.stringify({ ...current, ...body }), { status: 200 }),
      );
    }
    if (roleMatch && method === 'DELETE') {
      opts.onDelete?.(url);
      return Promise.resolve(new Response('{}', { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Fakes only `setTimeout`/`clearTimeout`, so the page's 500 ms autosave
 * debounce runs on a hand-driven clock while fetches and React keep real
 * microtasks. Call it after the first `findBy*`: testing-library's async
 * helpers wait on a real `setTimeout` and would hang once it is faked.
 */
function fakeAutosaveClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

/** Lets `ms` of fake time pass (one autosave debounce by default) and the save settle. */
function passTime(ms = 500) {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('GroupsPage', () => {
  it('is a valid React component', () => {
    expect(GroupsPage).toBeDefined();
    expect(typeof GroupsPage).toBe('function');
  });
});

describe('load failures (#696)', () => {
  it('shows an error banner with a retry button instead of an endless skeleton on a 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/v1/roles')) {
          return Promise.resolve(new Response(null, { status: 403 }));
        }
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }),
    );
    render(<GroupsPage />);
    expect(await screen.findByText('Не удалось загрузить список ролей: 403')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('keeps the roles of the newest read when an older retry answers last', async () => {
    const slowRetry = deferred<Response>();
    let reads = 0;
    const newest = [makeRole({ id: 'r-new', name: 'Свежая роль', squad_permissions: [] })];
    const oldest = [makeRole({ id: 'r-old', name: 'Старая роль', squad_permissions: [] })];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: ALL_PERMS }), { status: 200 }),
          );
        }
        reads += 1;
        if (reads === 1) return Promise.resolve(new Response(null, { status: 500 }));
        if (reads === 2) return slowRetry.promise;
        return Promise.resolve(new Response(JSON.stringify(newest), { status: 200 }));
      }),
    );
    render(<GroupsPage />);

    const retry = await screen.findByRole('button', { name: 'Повторить' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    // Имя роли есть и на вкладке, и в заголовке редактора — ищем вкладку.
    expect(await screen.findByRole('tab', { name: /Свежая роль/ })).toBeInTheDocument();
    slowRetry.resolve(new Response(JSON.stringify(oldest), { status: 200 }));
    await act(async () => {});

    expect(screen.getByRole('tab', { name: /Свежая роль/ })).toBeInTheDocument();
    expect(screen.queryByText('Старая роль')).not.toBeInTheDocument();
  });

  it('does not report the failure of an older retry once a newer read succeeded', async () => {
    const slowRetry = deferred<Response>();
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: ALL_PERMS }), { status: 200 }),
          );
        }
        reads += 1;
        if (reads === 1) return Promise.resolve(new Response(null, { status: 500 }));
        if (reads === 2) return slowRetry.promise;
        return Promise.resolve(
          new Response(
            JSON.stringify([makeRole({ id: 'r-new', name: 'Свежая роль', squad_permissions: [] })]),
            { status: 200 },
          ),
        );
      }),
    );
    render(<GroupsPage />);

    const retry = await screen.findByRole('button', { name: 'Повторить' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await screen.findByRole('tab', { name: /Свежая роль/ });
    slowRetry.resolve(new Response(null, { status: 500 }));
    await act(async () => {});

    expect(screen.queryByText(/Не удалось загрузить список ролей/)).not.toBeInTheDocument();
  });

  it('shows an error banner instead of an unhandled rejection on a network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('network down'))),
    );
    render(<GroupsPage />);
    expect(
      await screen.findByText('Не удалось загрузить список ролей: ошибка сети.'),
    ).toBeInTheDocument();
  });
});

describe('Owner banner text (#702)', () => {
  it('derives the flag and permission counts instead of hardcoding them', async () => {
    stubFetch({
      roles: [
        makeRole({ id: 'r-owner', name: 'Owner', squad_permissions: [], is_system_role: true }),
      ],
    });
    render(<GroupsPage />);
    const banner = await screen.findByText(/Owner всегда имеет все \d+ флагов доступа/);
    const flagCount = within(
      screen.getByRole('heading', { name: 'Доступ к панели' }).closest('section') as HTMLElement,
    ).getAllByRole('switch').length;
    expect(banner).toHaveTextContent(
      `Owner всегда имеет все ${flagCount} флагов доступа и все ${SQUAD_PERMISSIONS.length} прав в игре.`,
    );
  });
});

describe('preset dropdown — copy permissions from another role (ROLE-6)', () => {
  it('shows roles as tabs and one editor for the selected role (Ж2)', async () => {
    stubFetch({
      roles: [
        makeRole({ id: 'r-owner', name: 'Owner', is_system_role: true, squad_permissions: [] }),
        makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] }),
      ],
    });
    render(<GroupsPage />);

    const ownerTab = await screen.findByRole('tab', { name: /Owner/ });
    const adminTab = screen.getByRole('tab', { name: /Admin/ });
    expect(ownerTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: 'Owner' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Admin' })).toBeNull();

    fireEvent.click(adminTab);
    expect(adminTab).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('heading', { name: 'Admin' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Owner' })).toBeNull();

    // Стрелки по WAI-ARIA: влево — обратно к Owner.
    fireEvent.keyDown(adminTab, { key: 'ArrowLeft' });
    expect(ownerTab).toHaveAttribute('aria-selected', 'true');
  });

  it('lists every existing role as a copy-from preset option', async () => {
    stubFetch({
      roles: [
        makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: ['kick', 'ban'] }),
        makeRole({ id: 'r-mod', name: 'Moderator', squad_permissions: ['chat'] }),
      ],
    });
    render(<GroupsPage />);
    const select = (await screen.findByLabelText('Скопировать права из роли')) as HTMLSelectElement;
    const optionText = Array.from(select.options).map((o) => o.textContent);
    expect(optionText).toEqual([
      'Без пресета (пустая)',
      'Скопировать права из «Admin»',
      'Скопировать права из «Moderator»',
    ]);
  });

  it('creates a role whose squad_permissions are copied from the selected preset', async () => {
    const posted: Record<string, unknown>[] = [];
    stubFetch({
      roles: [
        makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: ['kick', 'ban'] }),
        makeRole({ id: 'r-mod', name: 'Moderator', squad_permissions: ['chat'] }),
      ],
      onPost: (b) => posted.push(b),
    });
    render(<GroupsPage />);
    const select = (await screen.findByLabelText('Скопировать права из роли')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'r-admin' } });
    fireEvent.click(screen.getByRole('button', { name: /создать роль/i }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.squad_permissions).toEqual(['kick', 'ban']);
  });

  it('creates an empty role when no preset is selected', async () => {
    const posted: Record<string, unknown>[] = [];
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: ['kick', 'ban'] })],
      onPost: (b) => posted.push(b),
    });
    render(<GroupsPage />);
    await screen.findByLabelText('Скопировать права из роли');
    fireEvent.click(screen.getByRole('button', { name: /создать роль/i }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.squad_permissions).toEqual([]);
  });
});

describe('role creation — double submit and network failures (#217)', () => {
  function interceptPost(handler: () => Promise<Response>) {
    const inner = stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
    });
    const posts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/api/v1/roles') && init?.method === 'POST') {
          posts.push(String(init.body));
          return handler();
        }
        return inner(input, init);
      }),
    );
    return posts;
  }

  it('sends one POST when «Создать роль» is clicked twice while the first is in flight', async () => {
    let release: (response: Response) => void = () => {};
    const posts = interceptPost(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    render(<GroupsPage />);
    await screen.findByLabelText('Скопировать права из роли');
    const button = screen.getByRole('button', { name: /создать роль/i });
    fireEvent.click(button);
    fireEvent.click(button);
    await act(async () => {
      release(new Response('{}', { status: 200 }));
    });

    expect(posts).toHaveLength(1);
  });

  it('shows a Russian banner instead of an unhandled rejection when the POST fails on the network', async () => {
    const posts = interceptPost(() => Promise.reject(new TypeError('Failed to fetch')));
    render(<GroupsPage />);
    await screen.findByLabelText('Скопировать права из роли');
    fireEvent.click(screen.getByRole('button', { name: /создать роль/i }));

    expect(await screen.findByText(/Ошибка сети/)).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(screen.getByRole('button', { name: /создать роль/i })).toBeEnabled();
  });
});

describe('realtime permission filter (ROLE-6)', () => {
  it('narrows the permission checkboxes to those matching the filter text', async () => {
    stubFetch({ roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: ['kick'] })] });
    render(<GroupsPage />);
    const card = (await screen.findByRole('heading', { name: 'Admin' })).closest('section');
    expect(card).not.toBeNull();
    const scope = within(card as HTMLElement);
    expect(scope.getByText('kick')).toBeInTheDocument();
    expect(scope.getByText('ban')).toBeInTheDocument();

    fireEvent.change(scope.getByLabelText('Фильтр прав'), { target: { value: 'kick' } });

    expect(scope.getByText('kick')).toBeInTheDocument();
    expect(scope.queryByText('ban')).not.toBeInTheDocument();
    expect(scope.queryByText('cameraman')).not.toBeInTheDocument();
  });

  it('shows an empty-result hint when nothing matches', async () => {
    stubFetch({ roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })] });
    render(<GroupsPage />);
    const card = (await screen.findByRole('heading', { name: 'Admin' })).closest('section');
    const scope = within(card as HTMLElement);
    fireEvent.change(scope.getByLabelText('Фильтр прав'), { target: { value: 'zzznope' } });
    expect(scope.getByText(/ничего не найдено по фильтру/i)).toBeInTheDocument();
    expect(scope.queryByText('kick')).not.toBeInTheDocument();
  });
});

describe('access flags — real switches (§6)', () => {
  it('flips the switch and saves the flag it names', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const flag = await screen.findByRole('switch', { name: 'Доступ к панели' });
    expect(flag).toHaveAttribute('aria-checked', 'false');
    fakeAutosaveClock();

    fireEvent.click(flag);

    expect(flag).toHaveAttribute('aria-checked', 'true');
    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual({ panel_access: true, expected_etag: expect.any(String) });
  });

  it('disables the dependent flags while panel access is off', async () => {
    stubFetch({ roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })] });
    render(<GroupsPage />);

    expect(await screen.findByRole('switch', { name: 'Доступ к панели' })).toBeEnabled();
    expect(screen.getByRole('switch', { name: 'Видит историю IP' })).toBeDisabled();
  });

  it('clears every dependent flag when panel access is switched off', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [
        makeRole({
          id: 'r-admin',
          name: 'Admin',
          squad_permissions: [],
          panel_access: true,
          can_view_ips: true,
        }),
      ],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const panelAccess = await screen.findByRole('switch', { name: 'Доступ к панели' });
    fakeAutosaveClock();
    fireEvent.click(panelAccess);

    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      panel_access: false,
      can_view_ips: false,
      can_manage_integrations: false,
    });
  });

  it('shows switches for the integration flags stored by the API', async () => {
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
    });
    render(<GroupsPage />);

    expect(
      await screen.findByRole('switch', { name: 'Может управлять интеграциями' }),
    ).toBeInTheDocument();
  });
});

describe('overlapping saves do not lose an interleaved edit (#694)', () => {
  it('keeps a permission toggled while an earlier PUT for the same role is still in flight', async () => {
    try {
      const role = makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] });
      const puts: Record<string, unknown>[] = [];
      // Two PUTs are resolved out of order: the older response arrives after the newer was sent.
      const resolvers: Array<(body: Record<string, unknown>) => void> = [];
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: ALL_PERMS }), { status: 200 }),
          );
        }
        if (url.endsWith('/api/v1/roles') && method === 'GET') {
          return Promise.resolve(new Response(JSON.stringify([role]), { status: 200 }));
        }
        if (/\/api\/v1\/roles\/[^/]+$/.test(url) && method === 'PUT') {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          puts.push(body);
          return new Promise<Response>((resolve) => {
            resolvers.push((fresh) =>
              resolve(new Response(JSON.stringify(fresh), { status: 200 })),
            );
          });
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      });
      vi.stubGlobal('fetch', fetchMock);

      render(<GroupsPage />);
      const card = (await screen.findByRole('heading', { name: 'Admin' })).closest('section');
      const scope = within(card as HTMLElement);

      vi.useFakeTimers();
      fireEvent.click(scope.getByLabelText('startvote'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(puts).toHaveLength(1);
      expect(puts[0]).toEqual({
        squad_permissions: ['startvote'],
        expected_etag: expect.any(String),
      });

      fireEvent.click(scope.getByLabelText('pause'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      // Saves of one role are queued: the second waits for the etag the first returns.
      expect(puts).toHaveLength(1);

      // The first (stale) request resolves with only `startvote` recorded server-side.
      expect(resolvers[0]).toBeDefined();
      await act(async () => {
        resolvers[0]?.({ ...role, squad_permissions: ['startvote'] });
        await Promise.resolve();
        await Promise.resolve();
      });

      // The interleaved `changemap` edit must survive the stale overwrite.
      expect(scope.getByLabelText('pause')).toBeChecked();
      expect(scope.getByLabelText('startvote')).toBeChecked();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(puts).toHaveLength(2);
      expect(puts[1]).toEqual({
        squad_permissions: ['startvote', 'pause'],
        expected_etag: expect.any(String),
      });

      await act(async () => {
        resolvers[1]?.({ ...role, squad_permissions: ['startvote', 'pause'] });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(scope.getByLabelText('pause')).toBeChecked();
      expect(scope.getByLabelText('startvote')).toBeChecked();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('infrastructure flag (#36)', () => {
  it('saves can_manage_infrastructure from its own switch', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [
        makeRole({ id: 'r-mod', name: 'Moderator', squad_permissions: [], panel_access: true }),
      ],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const flag = await screen.findByRole('switch', { name: 'Может управлять инфраструктурой' });
    expect(flag).toHaveAttribute('aria-checked', 'false');
    fakeAutosaveClock();
    fireEvent.click(flag);

    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual({ can_manage_infrastructure: true, expected_etag: expect.any(String) });
  });

  it('clears it together with panel access', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [
        makeRole({
          id: 'r-admin',
          name: 'Admin',
          squad_permissions: [],
          panel_access: true,
          can_manage_infrastructure: true,
        }),
      ],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const panelAccess = await screen.findByRole('switch', { name: 'Доступ к панели' });
    fakeAutosaveClock();
    fireEvent.click(panelAccess);

    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ panel_access: false, can_manage_infrastructure: false });
  });

  it('creates new roles without it', async () => {
    const posted: Record<string, unknown>[] = [];
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
      onPost: (b) => posted.push(b),
    });
    render(<GroupsPage />);
    await screen.findByLabelText('Скопировать права из роли');
    fireEvent.click(screen.getByRole('button', { name: /создать роль/i }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.can_manage_infrastructure).toBe(false);
  });
});

describe('role name editing (#695)', () => {
  it('does not send an empty name to the server while the field is cleared', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const nameInput = (await screen.findByLabelText('Название')) as HTMLInputElement;
    fakeAutosaveClock();
    fireEvent.change(nameInput, { target: { value: '' } });
    expect(nameInput.value).toBe('');

    await passTime(700);
    expect(puts).toHaveLength(0);
  });

  it('saves a valid name once it is retyped', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const nameInput = (await screen.findByLabelText('Название')) as HTMLInputElement;
    fakeAutosaveClock();
    fireEvent.change(nameInput, { target: { value: '' } });
    fireEvent.change(nameInput, { target: { value: 'Moderator' } });

    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual({ name: 'Moderator', expected_etag: expect.any(String) });
  });
});

describe('role color editing (#703)', () => {
  it('persists a palette color name typed into the colour code field', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const hexInput = (await screen.findByLabelText('Код цвета')) as HTMLInputElement;
    fakeAutosaveClock();
    fireEvent.change(hexInput, { target: { value: 'red' } });

    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual({ color: 'red', expected_etag: expect.any(String) });
  });
});

describe('role deletion — confirmation with a typed challenge', () => {
  it('deletes nothing until the role name is typed back', async () => {
    const deleted: string[] = [];
    stubFetch({
      roles: [
        makeRole({
          id: 'r-admin',
          name: 'Admin',
          squad_permissions: [],
          assigned_users_count: 3,
        }),
      ],
      onDelete: (url) => deleted.push(url),
    });
    render(<GroupsPage />);

    const card = (await screen.findByRole('heading', { name: 'Admin' })).closest('section');
    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: 'Удалить роль' }));

    const dialog = await screen.findByRole('dialog', { name: 'Удалить роль' });
    expect(dialog).toHaveTextContent('3 пользователей');
    expect(deleted).toHaveLength(0);

    const confirm = within(dialog).getByRole('button', { name: 'Удалить роль' });
    expect(confirm).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText('Введите имя роли, чтобы подтвердить'), {
      target: { value: 'Admin' },
    });
    expect(confirm).toBeEnabled();

    await act(async () => {
      fireEvent.click(confirm);
    });

    expect(deleted).toEqual(['/api/v1/roles/r-admin']);
  });

  it('deletes nothing when the confirmation is dismissed', async () => {
    const deleted: string[] = [];
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
      onDelete: (url) => deleted.push(url),
    });
    render(<GroupsPage />);

    const card = (await screen.findByRole('heading', { name: 'Admin' })).closest('section');
    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: 'Удалить роль' }));

    const dialog = await screen.findByRole('dialog', { name: 'Удалить роль' });
    await act(async () => {
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0]!);
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleted).toHaveLength(0);
  });

  it('hides the delete control from an operator without role:delete', async () => {
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
      permissions: ['role:view'],
    });
    render(<GroupsPage />);

    await screen.findByRole('heading', { name: 'Admin' });
    expect(screen.queryByRole('button', { name: 'Удалить роль' })).not.toBeInTheDocument();
  });
});

describe('Admins.cfg preview — shared generator, byte-identical (ROLE-6)', () => {
  it('renders exactly the bytes the shared buildManagedSegmentBody produces for the role', async () => {
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: ['kick', 'ban'] })],
    });
    render(<GroupsPage />);
    const card = (await screen.findByRole('heading', { name: 'Admin' })).closest('section');
    const scope = within(card as HTMLElement);
    const expected = buildManagedSegmentBody({
      roles: [{ name: 'Admin', squadPermissions: ['kick', 'ban'] }],
      admins: [],
    }).body;
    const pre = scope.getByTestId('admins-cfg-preview');
    expect(pre.textContent).toBe(expected);
    // The shared generator sorts permissions and emits the managed-segment header.
    expect(pre.textContent).toContain('Group=Admin:ban,kick');
    expect(pre.textContent).toContain('//SQUAD-PANEL BEGIN');
  });

  it('emits header + END only (no Group= line) for a role without permissions', async () => {
    stubFetch({ roles: [makeRole({ id: 'r-empty', name: 'Пустая', squad_permissions: [] })] });
    render(<GroupsPage />);
    const card = (await screen.findByRole('heading', { name: 'Пустая' })).closest('section');
    const scope = within(card as HTMLElement);
    const expected = buildManagedSegmentBody({
      roles: [{ name: 'Пустая', squadPermissions: [] }],
      admins: [],
    }).body;
    expect(scope.getByTestId('admins-cfg-preview').textContent).toBe(expected);
    expect(scope.getByTestId('admins-cfg-preview').textContent).not.toContain('Group=');
  });
});

describe('media flag (#157)', () => {
  it('saves can_manage_media from its own switch', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [
        makeRole({ id: 'r-mod', name: 'Moderator', squad_permissions: [], panel_access: true }),
      ],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const flag = await screen.findByRole('switch', { name: 'Может управлять медиа' });
    expect(flag).toHaveAttribute('aria-checked', 'false');
    expect(
      screen.getByText('Чужие записи и ссылки на них, таймкоды к записям.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/публикации медиа/)).not.toBeInTheDocument();
    fakeAutosaveClock();
    fireEvent.click(flag);

    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual({ can_manage_media: true, expected_etag: expect.any(String) });
  });

  it('is disabled without panel access and cleared together with it', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [
        makeRole({
          id: 'r-admin',
          name: 'Admin',
          squad_permissions: [],
          panel_access: true,
          can_manage_media: true,
        }),
      ],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const panelAccess = await screen.findByRole('switch', { name: 'Доступ к панели' });
    fakeAutosaveClock();
    fireEvent.click(panelAccess);
    expect(screen.getByRole('switch', { name: 'Может управлять медиа' })).toBeDisabled();

    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ panel_access: false, can_manage_media: false });
  });

  it('creates new roles without it', async () => {
    const posted: Record<string, unknown>[] = [];
    stubFetch({
      roles: [makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [] })],
      onPost: (b) => posted.push(b),
    });
    render(<GroupsPage />);
    await screen.findByLabelText('Скопировать права из роли');
    fireEvent.click(screen.getByRole('button', { name: /создать роль/i }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.can_manage_media).toBe(false);
  });
});

describe('concurrent role edits — etag (#157)', () => {
  /**
   * Serves one role; each PUT is answered by `answer` with the request body,
   * so a test decides per call between a fresh role and a 409.
   */
  function stubRoleServer(
    role: ReturnType<typeof makeRole>,
    answer: (body: Record<string, unknown>, call: number) => Response,
  ) {
    const puts: Record<string, unknown>[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ permissions: ALL_PERMS }), { status: 200 }),
        );
      }
      if (url.endsWith('/api/v1/roles') && method === 'GET') {
        return Promise.resolve(new Response(JSON.stringify([role]), { status: 200 }));
      }
      if (/\/api\/v1\/roles\/[^/]+$/.test(url) && method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        puts.push(body);
        return Promise.resolve(answer(body, puts.length));
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return puts;
  }

  it('sends the loaded etag, then the one each save returns', async () => {
    const role = makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [], etag: 'tag-0' });
    const puts = stubRoleServer(role, (body, call) => {
      const { expected_etag: _sent, ...patch } = body;
      return new Response(JSON.stringify({ ...role, ...patch, etag: `tag-${call}` }), {
        status: 200,
      });
    });
    render(<GroupsPage />);
    const card = (await screen.findByRole('heading', { name: 'Admin' })).closest('section');
    const scope = within(card as HTMLElement);
    fakeAutosaveClock();

    fireEvent.click(scope.getByLabelText('startvote'));
    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual({ squad_permissions: ['startvote'], expected_etag: 'tag-0' });

    fireEvent.click(scope.getByLabelText('pause'));
    await passTime();
    expect(puts).toHaveLength(2);
    expect(puts[1]).toEqual({ squad_permissions: ['startvote', 'pause'], expected_etag: 'tag-1' });
  });

  it('on role_changed shows the fresh role, says so, and drops the stale edit queued behind it', async () => {
    const role = makeRole({ id: 'r-admin', name: 'Admin', squad_permissions: [], etag: 'tag-0' });
    const fresh = makeRole({
      id: 'r-admin',
      name: 'Admin',
      squad_permissions: ['chat'],
      etag: 'tag-foreign',
    });
    let releaseConflict: () => void = () => undefined;
    const conflictSent = new Promise<void>((resolve) => {
      releaseConflict = resolve;
    });
    const puts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: ALL_PERMS }), { status: 200 }),
          );
        }
        if (url.endsWith('/api/v1/roles') && method === 'GET') {
          return Promise.resolve(new Response(JSON.stringify([role]), { status: 200 }));
        }
        if (/\/api\/v1\/roles\/[^/]+$/.test(url) && method === 'PUT') {
          puts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          // The first save is held until the test has queued a second edit.
          return conflictSent.then(
            () =>
              new Response(JSON.stringify({ error: 'role_changed', role: fresh }), {
                status: 409,
              }),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }),
    );
    render(<GroupsPage />);
    const card = (await screen.findByRole('heading', { name: 'Admin' })).closest('section');
    const scope = within(card as HTMLElement);
    fakeAutosaveClock();

    fireEvent.click(scope.getByLabelText('startvote'));
    await passTime();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ expected_etag: 'tag-0' });

    fireEvent.click(scope.getByLabelText('pause'));
    // Let the second edit's debounce fire while the first save is held.
    await passTime(650);
    expect(puts).toHaveLength(1);
    releaseConflict();

    await passTime(10);
    expect(screen.getByText(/уже изменил кто-то другой/)).toBeInTheDocument();
    expect(scope.getByLabelText('chat')).toBeChecked();
    expect(scope.getByLabelText('startvote')).not.toBeChecked();
    expect(scope.getByLabelText('pause')).not.toBeChecked();
    await passTime(50);
    expect(puts).toHaveLength(1);
  });
});

describe('explicit panel permissions (#205)', () => {
  const intern = (overrides: Partial<RoleFixture> = {}) =>
    makeRole({
      id: 'r-intern',
      name: 'Intern',
      squad_permissions: ['chat'],
      panel_access: true,
      ...overrides,
    });

  it('shows no checklist while the role derives its keys from the flags', async () => {
    stubFetch({ roles: [intern()] });
    render(<GroupsPage />);

    const toggle = await screen.findByRole('switch', { name: 'Явный набор прав' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('checkbox', { name: /Видеть серверы и их статус/ })).toBeNull();
  });

  it('turns the mode on with one save and reveals the checklist', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({ roles: [intern()], onPut: (b) => puts.push(b) });
    render(<GroupsPage />);

    const toggle = await screen.findByRole('switch', { name: 'Явный набор прав' });
    fakeAutosaveClock();
    fireEvent.click(toggle);
    await passTime();

    expect(puts).toEqual([{ explicit_permissions: true, expected_etag: expect.any(String) }]);
    expect(screen.getByText(/Ничего не отмечено/)).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: /Видеть серверы и их статус/ }),
    ).toBeInTheDocument();
  });

  it('saves the ticked keys as panel_permissions', async () => {
    const puts: Record<string, unknown>[] = [];
    stubFetch({
      roles: [intern({ explicit_permissions: true, panel_permissions: ['player:view'] })],
      onPut: (b) => puts.push(b),
    });
    render(<GroupsPage />);

    const events = await screen.findByRole('checkbox', { name: /Журнал игровых событий/ });
    expect(screen.getByRole('checkbox', { name: /Список игроков, ник, SteamID/ })).toBeChecked();
    fakeAutosaveClock();
    fireEvent.click(events);
    await passTime();

    expect(puts).toEqual([
      { panel_permissions: ['player:view', 'events:view'], expected_etag: expect.any(String) },
    ]);
  });

  it('greys out a key the role cannot unlock and says what it needs', async () => {
    stubFetch({ roles: [intern({ explicit_permissions: true })] });
    render(<GroupsPage />);

    const kick = await screen.findByRole('checkbox', { name: /Кикать игроков/ });
    expect(kick).toBeDisabled();
    expect(
      within(kick.closest('li') as HTMLElement).getByText(/нужно: право в игре kick/),
    ).toBeInTheDocument();
    const infra = screen.getByRole('checkbox', {
      name: /Редактировать конфиги в редакторе панели/,
    });
    expect(infra).toBeDisabled();
    expect(
      within(infra.closest('li') as HTMLElement).getByText(/Может управлять инфраструктурой/),
    ).toBeInTheDocument();
  });

  it('greys out combat:view for a role without combat_view (#256)', async () => {
    stubFetch({ roles: [intern({ explicit_permissions: true, combat_view: false })] });
    render(<GroupsPage />);

    const combat = await screen.findByRole('checkbox', { name: /Боевые данные/ });
    expect(combat).toBeDisabled();
    expect(
      within(combat.closest('li') as HTMLElement).getByText(/Видит боевые данные/),
    ).toBeInTheDocument();
  });

  it('enables combat:view for a role with combat_view (#256)', async () => {
    stubFetch({ roles: [intern({ explicit_permissions: true })] });
    render(<GroupsPage />);

    expect(await screen.findByRole('checkbox', { name: /Боевые данные/ })).toBeEnabled();
  });

  it('enables a gated key once the role has what it needs', async () => {
    stubFetch({
      roles: [intern({ explicit_permissions: true, squad_permissions: ['kick'] })],
    });
    render(<GroupsPage />);

    expect(await screen.findByRole('checkbox', { name: /Кикать игроков/ })).toBeEnabled();
  });

  it('disables the mode without panel access', async () => {
    stubFetch({ roles: [intern({ panel_access: false })] });
    render(<GroupsPage />);

    expect(await screen.findByRole('switch', { name: 'Явный набор прав' })).toBeDisabled();
  });

  it('is read-only for an operator without role:edit', async () => {
    stubFetch({
      roles: [intern({ explicit_permissions: true })],
      permissions: ['role:view'],
    });
    render(<GroupsPage />);

    expect(await screen.findByRole('switch', { name: 'Явный набор прав' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /Видеть серверы и их статус/ })).toBeDisabled();
  });
});
