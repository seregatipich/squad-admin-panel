// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/users'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/components/RoleColorDot', () => ({ RoleColorDot: () => null }));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));

import { UsersBrowser } from './UsersBrowser';

/** «⋯» строки → «Снять роль…»: снятие живёт в меню действий строки (спека §2.F). */
async function openRemove(name: string) {
  const trigger = await screen.findByRole('button', { name: `Действия: ${name}` });
  await act(async () => {
    fireEvent.click(trigger);
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Снять роль…' }));
}

const TEST_TIMEOUT_MS = 15_000;

describe('UsersBrowser', () => {
  it('is a valid React component', () => {
    expect(UsersBrowser).toBeDefined();
    expect(typeof UsersBrowser).toBe('function');
  });
});

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'player-alpha',
    steam_id64: '76561197999979001',
    canonical_name: 'Связанный',
    last_seen_at: '2026-07-20T10:30:00.000Z',
    role: { id: 'role-1', name: 'Admin', color: 'red', is_system_role: false },
    role_expires_at: null,
    role_comment: null,
    discord_linked: true,
    ...overrides,
  };
}

/** Every `DELETE …/role` the page sent, in order — the unassign requests. */
type RoleDeleteReply = { status: number; body?: unknown };

function stubFetch(
  users: unknown[],
  permissions: string[] = [],
  roleDelete: RoleDeleteReply = { status: 204 },
): { roleDeletes: string[] } {
  const roleDeletes: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/v1/users')) {
        return Promise.resolve(new Response(JSON.stringify(users), { status: 200 }));
      }
      if (url.startsWith('/api/v1/me')) {
        return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
      }
      if (url.startsWith('/api/v1/roles')) {
        return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
      }
      if (url.startsWith('/api/v1/players/') && init?.method === 'DELETE') {
        roleDeletes.push(url);
        return Promise.resolve(
          new Response(roleDelete.body === undefined ? null : JSON.stringify(roleDelete.body), {
            status: roleDelete.status,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }),
  );
  return { roleDeletes };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UsersBrowser Discord badge (DISCORD-4)', () => {
  it(
    'marks a linked panel user with the Discord badge',
    async () => {
      stubFetch([userRow()]);
      render(<UsersBrowser />);

      await screen.findByText('Связанный');
      expect(screen.getByText('Discord')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'renders no Discord badge for an unlinked panel user',
    async () => {
      stubFetch([
        userRow({ id: 'player-beta', canonical_name: 'Без Discord', discord_linked: false }),
      ]);
      render(<UsersBrowser />);

      await screen.findByText('Без Discord');
      expect(screen.queryByText('Discord')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );
});

describe('UsersBrowser role assignment', () => {
  it('renders a date-only picker and explains the optional comment', async () => {
    stubFetch([], ['user:manage_roles']);
    render(<UsersBrowser />);

    fireEvent.click(await screen.findByRole('button', { name: 'Назначить роль' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Дата…' }));

    expect(
      screen.getByRole('button', { name: 'Открыть календарь срока действия' }),
    ).toHaveTextContent('ДД/ММ/ГГГГ');
    expect(screen.getByPlaceholderText('Например: VIP по заявке')).toHaveAccessibleDescription(
      /причина выдачи видна другим администраторам/i,
    );
    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
  });
});

describe('UsersBrowser role removal', () => {
  it('asks for confirmation in a dialog and only then sends the request', async () => {
    const { roleDeletes } = stubFetch([userRow()], ['user:manage_roles']);
    render(<UsersBrowser />);

    await openRemove('Связанный');

    const confirm = await screen.findByRole('button', { name: 'Снять роль' });
    expect(
      screen.getByText(
        'Игрок «Связанный» потеряет роль «Admin» и всё, что она даёт. Роль можно выдать заново в любой момент.',
      ),
    ).toBeInTheDocument();
    expect(roleDeletes).toHaveLength(0);

    fireEvent.click(confirm);
    await waitFor(() => expect(roleDeletes).toEqual(['/api/v1/players/player-alpha/role']));
  });

  it('sends nothing when the confirmation is dismissed', async () => {
    const { roleDeletes } = stubFetch([userRow()], ['user:manage_roles']);
    render(<UsersBrowser />);

    await openRemove('Связанный');
    await screen.findByRole('button', { name: 'Снять роль' });

    const [cancel] = screen.getAllByRole('button', { name: 'Отмена' });
    fireEvent.click(cancel as HTMLElement);

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Снять роль' })).not.toBeInTheDocument(),
    );
    expect(roleDeletes).toHaveLength(0);
  });

  it('explains the last-owner refusal instead of leaving the row unchanged', async () => {
    stubFetch([userRow()], ['user:manage_roles'], {
      status: 409,
      body: { error: 'cannot_remove_last_owner' },
    });
    render(<UsersBrowser />);

    await openRemove('Связанный');
    fireEvent.click(await screen.findByRole('button', { name: 'Снять роль' }));

    expect(
      await screen.findByText(
        'Вы единственный Owner. Сначала выдайте роль Owner другому пользователю.',
      ),
    ).toBeInTheDocument();
  });

  it('offers «Снять» on an Owner row and leaves the last-Owner rule to the server', async () => {
    const { roleDeletes } = stubFetch(
      [
        userRow({
          role: { id: 'role-owner', name: 'Owner', color: 'red', is_system_role: true },
        }),
      ],
      ['user:manage_roles'],
    );
    render(<UsersBrowser />);

    await openRemove('Связанный');
    fireEvent.click(await screen.findByRole('button', { name: 'Снять роль' }));

    await waitFor(() => expect(roleDeletes).toEqual(['/api/v1/players/player-alpha/role']));
  });

  it('shows a Russian message for an unknown removal failure, not the raw code', async () => {
    stubFetch([userRow()], ['user:manage_roles'], { status: 500, body: { error: 'boom' } });
    render(<UsersBrowser />);

    await openRemove('Связанный');
    fireEvent.click(await screen.findByRole('button', { name: 'Снять роль' }));

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
  });
});

describe('UsersBrowser role removal over a dead network (#217)', () => {
  it('shows a Russian banner and closes the dialog instead of an unhandled rejection', async () => {
    stubFetch([userRow()], ['user:manage_roles']);
    const working = vi.mocked(fetch);
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown, init?: RequestInit) =>
        String(input).startsWith('/api/v1/players/') && init?.method === 'DELETE'
          ? Promise.reject(new TypeError('Failed to fetch'))
          : working(input as RequestInfo, init),
      ),
    );
    render(<UsersBrowser />);

    await openRemove('Связанный');
    fireEvent.click(await screen.findByRole('button', { name: 'Снять роль' }));

    expect(await screen.findByText('Не удалось снять роль')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('UsersBrowser filters', () => {
  it('loads /me and /roles once, not on every filter change', async () => {
    stubFetch([userRow()], ['user:manage_roles']);
    render(<UsersBrowser />);
    await screen.findByText('Связанный');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'abc' } });
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('q=abc'))).toBe(true),
    );

    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url.startsWith('/api/v1/me'))).toHaveLength(1);
    expect(urls.filter((url) => url.startsWith('/api/v1/roles'))).toHaveLength(1);
  });
});

describe('UsersBrowser permission and input handling', () => {
  type Route = (url: string, init?: RequestInit) => Response | undefined;

  function stubRoutes(permissions: string[], route: Route = () => undefined): void {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown, init?: RequestInit) => {
        const url = String(input);
        const custom = route(url, init);
        if (custom) return Promise.resolve(custom);
        if (url.startsWith('/api/v1/users')) {
          return Promise.resolve(new Response(JSON.stringify([userRow()]), { status: 200 }));
        }
        if (url.startsWith('/api/v1/me')) {
          return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
        }
        if (url.startsWith('/api/v1/roles')) {
          return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );
  }

  // Regression: a pasted query longer than 64 characters made every list
  // request a 400 (`q` is capped at 64 by the API).
  it('caps a long search text at the API limit instead of sending a request that fails', async () => {
    stubRoutes([]);
    render(<UsersBrowser />);
    await screen.findByText('Связанный');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: `  ${'a'.repeat(100)}` } });
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });

    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([url]) =>
              String(url).includes(`q=${'a'.repeat(64)}&`) ||
              String(url).endsWith(`q=${'a'.repeat(64)}`),
          ),
      ).toBe(true),
    );
    const longest = vi
      .mocked(fetch)
      .mock.calls.map(([url]) => new URL(String(url), 'http://test').searchParams.get('q') ?? '')
      .reduce((max, q) => Math.max(max, q.length), 0);
    expect(longest).toBe(64);
  });

  // Regression: a missing role:view left the role filter empty with no hint.
  it('explains why the role filter is empty when the role list is forbidden', async () => {
    stubRoutes([], (url) =>
      url.startsWith('/api/v1/roles')
        ? new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
        : undefined,
    );
    render(<UsersBrowser />);

    expect(
      await screen.findByText('Нет права просмотра ролей: фильтр по роли недоступен.'),
    ).toBeInTheDocument();
  });

  // Regression: a 403 on the player search (needs player:view) was swallowed.
  it('explains a forbidden player search in the assign dialog', async () => {
    stubRoutes(['user:manage_roles'], (url) =>
      url.startsWith('/api/v1/players?q=')
        ? new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
        : undefined,
    );
    render(<UsersBrowser />);

    fireEvent.click(await screen.findByRole('button', { name: 'Назначить роль' }));
    fireEvent.change(screen.getByPlaceholderText('ник или SteamID64'), {
      target: { value: 'ab' },
    });

    expect(
      await screen.findByText('Нет права просмотра игроков: поиск недоступен.'),
    ).toBeInTheDocument();
  });

  it('keeps the table hidden and offers a retry when a filtered reload fails', async () => {
    let usersCalls = 0;
    stubRoutes([], (url) => {
      if (!url.startsWith('/api/v1/users')) return undefined;
      usersCalls += 1;
      return usersCalls === 1 ? undefined : new Response(null, { status: 500 });
    });
    render(<UsersBrowser />);
    await screen.findByText('Связанный');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'abc' } });
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });

    expect(
      await screen.findByText(/Не удалось загрузить список пользователей/),
    ).toBeInTheDocument();
    expect(screen.queryByText('Связанный')).not.toBeInTheDocument();
    expect(screen.queryByText('Нет пользователей по фильтру')).not.toBeInTheDocument();
  });
});

describe('UsersBrowser load error handling (#740)', () => {
  it('shows a retryable error instead of hanging on the skeleton when /api/v1/users fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown) => {
        const url = String(input);
        if (url.startsWith('/api/v1/users')) {
          return Promise.resolve(new Response(null, { status: 500 }));
        }
        if (url.startsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: [] }), { status: 200 }),
          );
        }
        if (url.startsWith('/api/v1/roles')) {
          return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );
    render(<UsersBrowser />);

    expect(
      await screen.findByText(
        'Не удалось загрузить список пользователей. Сервер вернул ошибку (код 500).',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('surfaces a network failure instead of an unhandled rejection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    );
    render(<UsersBrowser />);

    expect(await screen.findByText(/Не удалось связаться с сервером/)).toBeInTheDocument();
  });
});

describe('AssignModal role list failures (#739)', () => {
  it('shows an error instead of crashing when /api/v1/roles answers 403', async () => {
    stubFetch([userRow()], ['user:manage_roles']);
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/roles') {
        // Answered a macrotask late: the dialog mounts before the roles load, so
        // the banner must be awaited, not read right after the dialog appears.
        return new Promise((resolve) => {
          setTimeout(
            () => resolve(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })),
            10,
          );
        });
      }
      if (url.startsWith('/api/v1/users')) {
        return Promise.resolve(new Response(JSON.stringify([userRow()]), { status: 200 }));
      }
      if (url.startsWith('/api/v1/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ permissions: ['user:manage_roles'] }), { status: 200 }),
        );
      }
      if (url.startsWith('/api/v1/players/') && init?.method === 'DELETE') {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    render(<UsersBrowser />);

    fireEvent.click(await screen.findByRole('button', { name: 'Назначить роль' }));

    const dialog = await screen.findByRole('dialog', { name: 'Назначить роль' });
    expect(
      await within(dialog).findByText(/Не удалось загрузить список ролей/),
    ).toBeInTheDocument();
    // The role select must stay usable (empty) rather than the render
    // throwing on `roles.filter` against a `{ error: 'forbidden' }` object.
    expect(within(dialog).getByLabelText('Роль')).toBeInTheDocument();
  });
});
