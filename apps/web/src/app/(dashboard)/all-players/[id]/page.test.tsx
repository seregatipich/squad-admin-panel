// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/all-players/b1e2c3d4-0000-0000-0000-000000000001'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/components/RoleColorDot', () => ({ RoleColorDot: () => null }));
// Sections whose permission gating the page decides record the props they receive,
// so the wiring `me` -> prop is asserted instead of being replaced by `() => null`.
const gated = vi.hoisted(() => ({
  marks: [] as Array<{ canEdit: boolean }>,
  bonus: [] as Array<{ canManage: boolean; canAssign: boolean }>,
  reportPlayer: [] as Array<{ canViewServers: boolean }>,
}));
vi.mock('@/components/PlayerMarks', () => ({
  PlayerMarks: (props: { canEdit: boolean }) => {
    gated.marks.push({ canEdit: props.canEdit });
    return null;
  },
}));
vi.mock('./BonusSection', () => ({
  BonusSection: (props: { canManage: boolean; canAssign: boolean }) => {
    gated.bonus.push({ canManage: props.canManage, canAssign: props.canAssign });
    return null;
  },
}));
vi.mock('./ChatHistorySection', () => ({
  ChatHistorySection: () => <div data-testid="chat-history" />,
}));
vi.mock('@/components/DossierSection', () => ({ DossierSection: () => null }));
vi.mock('./GeoAnomaliesSection', () => ({ GeoAnomaliesSection: () => null }));
vi.mock('./NotesSection', () => ({ NotesSection: () => null }));
vi.mock('./PlayerTeamkillsSection', () => ({ PlayerTeamkillsSection: () => null }));
vi.mock('./PresenceSection', () => ({ PresenceSection: () => null }));
vi.mock('@/components/RecentMatchesSection', () => ({ RecentMatchesSection: () => null }));
vi.mock('./ReportPlayerSection', () => ({
  ReportPlayerSection: (props: { canViewServers: boolean }) => {
    gated.reportPlayer.push({ canViewServers: props.canViewServers });
    return null;
  },
}));
vi.mock('./ReportsSection', () => ({ ReportsSection: () => null }));
vi.mock('./VotesSection', () => ({ VotesSection: () => null }));

import PlayerDetailPage from './page';

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';
const EOS_ID = '0002a1b2c3d4e5f60708090a0b0c0d0e';

const PLAYER_RESPONSE = {
  player: {
    id: PLAYER_ID,
    steam_id64: '76561198000000001' as string | null,
    canonical_name: 'CurrentNick',
    eos_id: null as string | null,
    first_seen_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
    total_time_played_seconds: 3600,
  },
  names: [
    {
      name: 'OldNick',
      name_normalized: 'oldnick',
      first_seen_at: new Date().toISOString(),
      last_seen_at: new Date().toISOString(),
      observation_count: 2,
    },
  ],
  ips: [],
  locations: [],
  ips_visible: false,
  geo_configured: true,
};

interface MockRole {
  id: string;
  name: string;
  color: string;
  is_system_role: boolean;
  role_expires_at: string | null;
  role_comment: string | null;
}

function mockFetch(opts: {
  canBan: boolean;
  canManageRoles?: boolean;
  canEditWhitelist?: boolean;
  canViewEvents?: boolean;
  canManageEconomy?: boolean;
  canSetFlags?: boolean;
  canViewServers?: boolean;
  whitelistRole?: { id: string; name: string };
  currentRole?: MockRole;
  checkMatched?: boolean;
  player?: Partial<(typeof PLAYER_RESPONSE)['player']>;
}) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/api/v1/whitelist/members' && init?.method === 'POST') {
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, changed: true }), { status: 201 }),
      );
    }
    if (url === `/api/v1/players/${PLAYER_ID}`) {
      const body = opts.player
        ? { ...PLAYER_RESPONSE, player: { ...PLAYER_RESPONSE.player, ...opts.player } }
        : PLAYER_RESPONSE;
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }
    if (url === '/api/v1/me') {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            player_id: 'me-1',
            permissions: [
              ...(opts.canManageRoles ? ['user:manage_roles'] : []),
              ...(opts.canEditWhitelist ? ['whitelist:edit'] : []),
              ...(opts.canViewEvents ? ['events:view'] : []),
              ...(opts.canSetFlags ? ['player:set_flags'] : []),
              ...(opts.canViewServers ? ['server:view'] : []),
            ],
            can_manage_economy: opts.canManageEconomy ?? false,
            squad_permissions: opts.canBan ? ['ban'] : [],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.startsWith('/api/v1/whitelist/settings')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            whitelist_role_id: opts.whitelistRole?.id ?? null,
            whitelist_role_name: opts.whitelistRole?.name ?? null,
          }),
          { status: 200 },
        ),
      );
    }
    if (url === `/api/v1/players/${PLAYER_ID}/role`) {
      return Promise.resolve(
        new Response(JSON.stringify({ role: opts.currentRole ?? null }), { status: 200 }),
      );
    }
    if (url === '/api/v1/roles') {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: 'role-admin',
              name: 'Admin',
              color: 'sky',
              is_system_role: false,
              role_expires_at: null,
              role_comment: null,
            },
          ]),
          { status: 200 },
        ),
      );
    }
    if (url.startsWith('/api/v1/banned-names/check')) {
      return Promise.resolve(
        new Response(
          JSON.stringify(
            opts.checkMatched
              ? {
                  matched: true,
                  rule: {
                    id: 'rule-1',
                    pattern: 'CurrentNick',
                    match_type: 'exact',
                    action: 'kick',
                    reason: null,
                    is_active: true,
                  },
                  can_mutate: opts.canBan,
                }
              : { matched: false, rule: null, can_mutate: opts.canBan },
          ),
          { status: 200 },
        ),
      );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  gated.marks.length = 0;
  gated.bonus.length = 0;
  gated.reportPlayer.length = 0;
});

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
}

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <PlayerDetailPage params={Promise.resolve({ id: PLAYER_ID })} />
      </Suspense>,
    );
  });
}

/**
 * Секции страницы сгруппированы по вкладкам: содержимое неактивной вкладки
 * скрыто, пока не кликнуть её заголовок.
 */
async function openTab(name: string) {
  const tab = await screen.findByRole('tab', { name });
  await act(async () => {
    fireEvent.click(tab);
  });
}

describe('PlayerDetailPage', () => {
  // Regression (#472): a decoded route id reached API paths unchecked.
  it('refuses a route id that is not a UUID without calling the API', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <PlayerDetailPage params={Promise.resolve({ id: '../../api/v1/players/x?' })} />
        </Suspense>,
      );
    });

    expect(await screen.findByText('Некорректный идентификатор игрока')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Regression: the chat history API requires events:view, so a viewer without
  // it only ever got a failing section.
  it('shows the chat history only to viewers with events:view', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: false }));
    await renderPage();
    await openTab('Чат и ники');
    await screen.findByText('OldNick');
    expect(screen.queryByTestId('chat-history')).not.toBeInTheDocument();
    cleanup();

    vi.stubGlobal('fetch', mockFetch({ canBan: false, canViewEvents: true }));
    await renderPage();
    await openTab('Чат и ники');
    expect(await screen.findByTestId('chat-history')).toBeInTheDocument();
  });

  it('is a valid React component', () => {
    expect(PlayerDetailPage).toBeDefined();
    expect(typeof PlayerDetailPage).toBe('function');
  });

  it('renders the «Ник забанен» badge when the current nick matches an active rule', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: true, checkMatched: true }));
    await renderPage();
    expect(await screen.findByText(/ник забанен/i)).toBeInTheDocument();
  });

  it('hides history-row «Забанить ник» buttons without the ban squad permission', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: false }));
    await renderPage();
    await screen.findByText('OldNick');
    expect(screen.queryByRole('button', { name: /забанить ник/i })).not.toBeInTheDocument();
  });

  it('a history-row «Забанить ник» button opens the modal prefilled with that historical nick', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: true }));
    await renderPage();
    await openTab('Чат и ники');
    const row = (await screen.findByText('OldNick')).closest('tr');
    if (!row) throw new Error('history row not found');
    const button = within(row).getByRole('button', { name: /забанить ник/i });
    fireEvent.click(button);

    const patternInput = (await screen.findByLabelText(/паттерн/i)) as HTMLInputElement;
    await waitFor(() => expect(patternInput.value).toBe('OldNick'));
  });

  it('renders EOS copy button when eos_id is set and copies on click', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    vi.stubGlobal('fetch', mockFetch({ canBan: false, player: { eos_id: EOS_ID } }));
    await renderPage();
    await openTab('Обзор');

    const button = await screen.findByRole('button', { name: /скопировать/i });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith(EOS_ID);
    expect(await screen.findByText(/скопировано/i)).toBeInTheDocument();
  });

  it('hides EOS copy button when eos_id is null', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: false }));
    await renderPage();
    await screen.findByText('OldNick');
    expect(screen.queryByRole('button', { name: /скопировать/i })).not.toBeInTheDocument();
  });

  it('renders initials avatar in the header', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: false, player: { canonical_name: 'Test Player' } }));
    await renderPage();
    const avatar = await screen.findByTestId('player-avatar');
    expect(avatar).toHaveTextContent('TP');
  });

  it('EOS-only player renders without Steam link and with working copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    vi.stubGlobal(
      'fetch',
      mockFetch({ canBan: false, player: { steam_id64: null, eos_id: EOS_ID } }),
    );
    await renderPage();
    await openTab('Обзор');

    const button = await screen.findByRole('button', { name: /скопировать/i });
    expect(document.querySelector('a[href*="steamcommunity.com"]')).toBeNull();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith(EOS_ID);
  });

  it('uses the same explained date-only picker in the player role editor', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: false, canManageRoles: true }));
    await renderPage();
    await openTab('Роли');

    fireEvent.click(await screen.findByRole('button', { name: 'Выдать роль' }));

    expect(
      screen.getByRole('button', { name: 'Открыть календарь срока действия' }),
    ).toHaveTextContent('ДД/ММ/ГГГГ');
    expect(screen.getByPlaceholderText('Например: VIP по заявке')).toHaveAccessibleDescription(
      /причина выдачи видна другим администраторам/i,
    );
    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
  });

  describe('whitelist quick action (#8)', () => {
    const WHITELIST_ROLE = { id: 'role-wl', name: 'Whitelist' };
    const ADMIN_ROLE: MockRole = {
      id: 'role-admin',
      name: 'Admin',
      color: 'sky',
      is_system_role: false,
      role_expires_at: null,
      role_comment: null,
    };
    const OWNER_ROLE: MockRole = {
      ...ADMIN_ROLE,
      id: 'role-owner',
      name: 'Owner',
      is_system_role: true,
    };

    async function whitelistCard(): Promise<HTMLElement> {
      const title = await screen.findByText('Whitelist');
      const card = title.closest('section');
      if (!card) throw new Error('whitelist card not found');
      return card;
    }

    function memberPosts(fetchMock: ReturnType<typeof mockFetch>) {
      return fetchMock.mock.calls.filter(
        ([url, init]) => url === '/api/v1/whitelist/members' && init?.method === 'POST',
      );
    }

    it('offers «В whitelist» for a roleless player and adds them in one click', async () => {
      const fetchMock = mockFetch({
        canBan: false,
        canEditWhitelist: true,
        whitelistRole: WHITELIST_ROLE,
      });
      vi.stubGlobal('fetch', fetchMock);
      await renderPage();
      const card = await whitelistCard();

      await act(async () => {
        fireEvent.click(await within(card).findByRole('button', { name: 'В whitelist' }));
      });

      await waitFor(() => expect(memberPosts(fetchMock)).toHaveLength(1));
    });

    it('hides «В whitelist» for a player with another role when the viewer cannot manage roles', async () => {
      vi.stubGlobal(
        'fetch',
        mockFetch({
          canBan: false,
          canEditWhitelist: true,
          whitelistRole: WHITELIST_ROLE,
          currentRole: ADMIN_ROLE,
        }),
      );
      await renderPage();
      const card = await whitelistCard();

      expect(
        await within(card).findByText(/у него роль «Admin»\. Заменить её может только/),
      ).toBeInTheDocument();
      expect(within(card).queryByRole('button', { name: 'В whitelist' })).toBeNull();
    });

    it('never offers «В whitelist» for an Owner, even to a role manager', async () => {
      vi.stubGlobal(
        'fetch',
        mockFetch({
          canBan: false,
          canManageRoles: true,
          canEditWhitelist: true,
          whitelistRole: WHITELIST_ROLE,
          currentRole: OWNER_ROLE,
        }),
      );
      await renderPage();
      const card = await whitelistCard();

      expect(
        await within(card).findByText(/у него роль «Owner», её нельзя заменить через whitelist/),
      ).toBeInTheDocument();
      expect(within(card).queryByRole('button', { name: 'В whitelist' })).toBeNull();
    });

    it('asks a role manager to confirm replacing the named role before adding', async () => {
      const fetchMock = mockFetch({
        canBan: false,
        canManageRoles: true,
        canEditWhitelist: true,
        whitelistRole: WHITELIST_ROLE,
        currentRole: ADMIN_ROLE,
      });
      vi.stubGlobal('fetch', fetchMock);
      await renderPage();
      const card = await whitelistCard();

      await act(async () => {
        fireEvent.click(await within(card).findByRole('button', { name: 'В whitelist' }));
      });
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByText(/Роль «Admin» будет заменена ролью whitelist/),
      ).toBeInTheDocument();
      expect(memberPosts(fetchMock)).toHaveLength(0);

      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Заменить роль' }));
      });
      await waitFor(() => expect(memberPosts(fetchMock)).toHaveLength(1));
    });

    it('refreshes the "Роль" card the moment whitelist membership changes it, without a page reload (#477)', async () => {
      let role: MockRole | null = ADMIN_ROLE;
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === '/api/v1/whitelist/members' && init?.method === 'POST') {
          role = {
            ...WHITELIST_ROLE,
            color: 'sky',
            is_system_role: false,
            role_expires_at: null,
            role_comment: null,
          };
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true, changed: true }), { status: 201 }),
          );
        }
        if (url === `/api/v1/players/${PLAYER_ID}`) {
          return Promise.resolve(new Response(JSON.stringify(PLAYER_RESPONSE), { status: 200 }));
        }
        if (url === '/api/v1/me') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                player_id: 'me-1',
                permissions: ['user:manage_roles', 'whitelist:edit'],
                squad_permissions: [],
              }),
              { status: 200 },
            ),
          );
        }
        if (url.startsWith('/api/v1/whitelist/settings')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                whitelist_role_id: WHITELIST_ROLE.id,
                whitelist_role_name: WHITELIST_ROLE.name,
              }),
              { status: 200 },
            ),
          );
        }
        if (url === `/api/v1/players/${PLAYER_ID}/role`) {
          return Promise.resolve(new Response(JSON.stringify({ role }), { status: 200 }));
        }
        if (url === '/api/v1/roles') {
          return Promise.resolve(new Response(JSON.stringify([ADMIN_ROLE]), { status: 200 }));
        }
        if (url.startsWith('/api/v1/banned-names/check')) {
          return Promise.resolve(
            new Response(JSON.stringify({ matched: false, rule: null, can_mutate: false }), {
              status: 200,
            }),
          );
        }
        return Promise.reject(new Error(`unexpected fetch: ${url}`));
      });
      vi.stubGlobal('fetch', fetchMock);
      await renderPage();
      await openTab('Роли');

      const roleCardBefore = (await screen.findByText('Роль')).closest('section');
      if (!roleCardBefore) throw new Error('role card not found');
      expect(within(roleCardBefore).getByText('Admin')).toBeInTheDocument();

      const card = await whitelistCard();
      await act(async () => {
        fireEvent.click(await within(card).findByRole('button', { name: 'В whitelist' }));
      });
      const dialog = await screen.findByRole('dialog');
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Заменить роль' }));
      });

      const roleCardAfter = (await screen.findByText('Роль')).closest('section');
      if (!roleCardAfter) throw new Error('role card not found');
      await waitFor(() => expect(within(roleCardAfter).getByText('Whitelist')).toBeInTheDocument());
      expect(within(roleCardAfter).queryByText('Admin')).not.toBeInTheDocument();
    }, 15_000);
  });

  describe('playerId path safety (#480)', () => {
    it('rejects a non-UUID route param without ever calling the API', async () => {
      const fetchMock = mockFetch({ canBan: false });
      vi.stubGlobal('fetch', fetchMock);
      await act(async () => {
        render(
          <Suspense fallback={null}>
            <PlayerDetailPage
              params={Promise.resolve({ id: '..%2Fapi%2Fv1%2Fwhitelist%2Fmembers%2Fx' })}
            />
          </Suspense>,
        );
      });
      expect(await screen.findByText('Некорректный идентификатор игрока')).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('role change error messages (#478)', () => {
    const ADMIN_ROLE: MockRole = {
      id: 'role-admin',
      name: 'Admin',
      color: 'sky',
      is_system_role: false,
      role_expires_at: null,
      role_comment: null,
    };

    it('shows "insufficient rights" for a generic permission-hook 403 on removal, not the Owner text', async () => {
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `/api/v1/players/${PLAYER_ID}/role` && init?.method === 'DELETE') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }),
          );
        }
        return mockFetch({ canBan: false, canManageRoles: true, currentRole: ADMIN_ROLE })(
          input,
          init,
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      await renderPage();
      await openTab('Роли');

      fireEvent.click(await screen.findByRole('button', { name: 'Снять роль' }));
      const dialog = await screen.findByRole('dialog');
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Снять роль' }));
      });

      expect(await screen.findByText('Недостаточно прав для этого действия.')).toBeInTheDocument();
      expect(screen.queryByText('Нельзя выдать роль Owner через UI.')).not.toBeInTheDocument();
    });

    it('names the removed player, not the viewer, in the last-Owner 409 message', async () => {
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === `/api/v1/players/${PLAYER_ID}/role` && init?.method === 'DELETE') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'cannot_remove_last_owner' }), { status: 409 }),
          );
        }
        return mockFetch({ canBan: false, canManageRoles: true, currentRole: ADMIN_ROLE })(
          input,
          init,
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      await renderPage();
      await openTab('Роли');

      fireEvent.click(await screen.findByRole('button', { name: 'Снять роль' }));
      const dialog = await screen.findByRole('dialog');
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Снять роль' }));
      });

      expect(await screen.findByText(/последний Owner панели/)).toBeInTheDocument();
    });
  });

  it('builds the avatar initials from whole code points, not half an emoji', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: false, player: { canonical_name: '😀Нику' } }));
    await renderPage();

    expect(await screen.findByTestId('player-avatar')).toHaveTextContent('😀');
  });
  describe('permission wiring of the gated sections', () => {
    it('hands the economy and role-management permissions to the bonus section independently', async () => {
      vi.stubGlobal('fetch', mockFetch({ canBan: false, canManageEconomy: true }));
      await renderPage();
      await openTab('Бонусы');
      await waitFor(() =>
        expect(gated.bonus.at(-1)).toEqual({ canManage: true, canAssign: false }),
      );

      cleanup();
      vi.stubGlobal('fetch', mockFetch({ canBan: false, canManageRoles: true }));
      await renderPage();
      await openTab('Бонусы');
      await waitFor(() =>
        expect(gated.bonus.at(-1)).toEqual({ canManage: false, canAssign: true }),
      );
    });

    it('gives the bonus section no rights to a viewer who holds neither permission', async () => {
      vi.stubGlobal('fetch', mockFetch({ canBan: false }));
      await renderPage();
      await openTab('Бонусы');

      await waitFor(() => expect(gated.bonus.length).toBeGreaterThan(0));
      expect(gated.bonus.every((props) => !props.canManage && !props.canAssign)).toBe(true);
    });

    it('lets player:set_flags edit the marks and server:view pick servers for a report', async () => {
      vi.stubGlobal('fetch', mockFetch({ canBan: false, canSetFlags: true, canViewServers: true }));
      await renderPage();

      await waitFor(() => expect(gated.marks.at(-1)).toEqual({ canEdit: true }));
      await waitFor(() => expect(gated.reportPlayer.at(-1)).toEqual({ canViewServers: true }));
    });

    it('keeps the marks read-only and the report server list closed without those permissions', async () => {
      vi.stubGlobal('fetch', mockFetch({ canBan: false }));
      await renderPage();
      await screen.findByTestId('player-avatar');

      expect(gated.marks.length).toBeGreaterThan(0);
      expect(gated.marks.every((props) => !props.canEdit)).toBe(true);
      expect(gated.reportPlayer.every((props) => !props.canViewServers)).toBe(true);
    });
  });
});
