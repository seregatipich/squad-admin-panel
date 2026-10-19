// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/lib/dal';
import { MeProvider } from '@/lib/me-context';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/all-players/b1e2c3d4-0000-0000-0000-000000000001'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: () => undefined,
  useLiveBusState: () => 'closed',
}));

import { buildPlayerKillsApiPath } from './PlayerKillsSection';
import PlayerDetailPage from './page';

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';

const OPERATOR: Me = {
  player_id: 'operator-1',
  steam_id64: null,
  canonical_name: 'Оператор',
  avatar_url: null,
  permissions: [
    'player:view',
    'player:view_ips',
    'player:set_flags',
    'server:view',
    'events:view',
    'user:manage_roles',
    'whitelist:edit',
    'mod:unban',
  ],
  squad_permissions: ['ban', 'chat'],
  combat_view: true,
};

const PLAYER_RESPONSE = {
  player: {
    id: PLAYER_ID,
    steam_id64: '76561198000000001',
    canonical_name: 'CurrentNick',
    eos_id: null,
    first_seen_at: '2026-01-01T00:00:00.000Z',
    last_seen_at: '2026-01-02T00:00:00.000Z',
    total_time_played_seconds: 3600,
  },
  clan: null,
  names: [],
  ips: [],
  locations: [],
  ips_visible: true,
  geo_configured: true,
};

/** Answers the player card, the shared reads and a 404 to every section read; records every GET. */
function stubApi() {
  const requested: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? 'GET') === 'GET') requested.push(url);
      if (url === `/api/v1/players/${PLAYER_ID}`) {
        return new Response(JSON.stringify(PLAYER_RESPONSE));
      }
      if (url === '/api/v1/servers') {
        return new Response(JSON.stringify({ items: [{ id: 's1', display_name: 'Сервер' }] }));
      }
      if (url === '/api/v1/mark-types' || url === '/api/v1/roles') {
        return new Response(JSON.stringify([]));
      }
      if (url.endsWith('/role')) return new Response(JSON.stringify({ role: null }));
      return new Response(JSON.stringify({ error: 'not_stubbed' }), { status: 404 });
    }),
  );
  return requested;
}

async function renderPage(me: Me = OPERATOR) {
  await act(async () => {
    render(
      <MeProvider initialMe={me}>
        <Suspense fallback={null}>
          <PlayerDetailPage params={Promise.resolve({ id: PLAYER_ID })} />
        </Suspense>
      </MeProvider>,
    );
  });
  await screen.findByRole('tablist', { name: 'Разделы профиля' });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

function count(requested: string[], url: string): number {
  return requested.filter((entry) => entry === url).length;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // The selected tab lives in the URL hash; a test must not open on the previous one's tab.
  window.history.replaceState(null, '', '/');
});

describe('player card requests', () => {
  it('opens on the history tab and loads only it, never fetching /me again', async () => {
    const requested = stubApi();
    await renderPage();

    expect(screen.getAllByRole('tab')[0]).toHaveAccessibleName('История');
    expect(screen.getByRole('tab', { name: 'История' })).toHaveAttribute('aria-selected', 'true');
    expect(count(requested, '/api/v1/me')).toBe(0);
    expect(requested).toContain(`/api/v1/players/${PLAYER_ID}`);
    // The history a moderator starts from: summary, warns/kicks/bans, teamkills, chat, kills.
    expect(requested).toContain(`/api/v1/players/${PLAYER_ID}/moderation-summary`);
    expect(requested).toContain(buildPlayerKillsApiPath(PLAYER_ID));
    expect(requested).toContain(`/api/v1/players/${PLAYER_ID}/teamkills`);
    expect(requested.some((url) => url.startsWith('/api/v1/chat/messages?'))).toBe(true);
    expect(requested.some((url) => url.includes('/moderation-actions'))).toBe(true);
    // Panels of tabs nobody opened stay unmounted: no request for them.
    expect(requested.some((url) => url.includes('/dossier'))).toBe(false);
    expect(requested.some((url) => url.includes('/steam'))).toBe(false);
    expect(requested.some((url) => url.includes('/bonuses'))).toBe(false);
    expect(requested.some((url) => url.includes('/alts'))).toBe(false);
  });

  it('puts the admin summary and sanctions on top and the kill statistics last', async () => {
    stubApi();
    await renderPage();

    const panel = screen.getByRole('tabpanel', { name: 'История' });
    const headings = within(panel)
      .getAllByRole('heading')
      .map((heading) => heading.textContent ?? '');
    const order = ['Сводка', 'История модерации', 'Тимкиллы', 'Чат', 'Убийства'].map((title) =>
      headings.findIndex((text) => text.startsWith(title)),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('sends no combat request when the viewer lacks the combat_view role flag', async () => {
    const requested = stubApi();
    await renderPage({ ...OPERATOR, combat_view: false });

    expect(requested.some((url) => url.startsWith('/api/v1/combat-events'))).toBe(false);
    expect(requested.some((url) => url.endsWith('/teamkills'))).toBe(false);
    expect(requested.some((url) => url.includes('/moderation-actions'))).toBe(true);
  });

  // The messaging routes need the panel key as well as Squad `chat` (#210): the button must not
  // be offered to a viewer who would only get a 403.
  it('offers the direct message only with both Squad chat and server:message', async () => {
    const button = () => screen.queryByRole('button', { name: /Сообщение игроку/ });
    stubApi();
    await renderPage();
    expect(button()).toBeNull();
    cleanup();

    stubApi();
    await renderPage({ ...OPERATOR, permissions: [...OPERATOR.permissions, 'server:message'] });
    expect(button()).not.toBeNull();
    cleanup();

    stubApi();
    await renderPage({
      ...OPERATOR,
      permissions: [...OPERATOR.permissions, 'server:message'],
      squad_permissions: ['ban'],
    });
    expect(button()).toBeNull();
  });

  it('loads a tab only when it is first opened', async () => {
    const requested = stubApi();
    await renderPage();
    const before = requested.length;

    await userEvent.click(screen.getByRole('tab', { name: 'Активность' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(requested.length).toBeGreaterThan(before);
    expect(requested.some((url) => url.includes('/dossier'))).toBe(true);
  });

  it('asks for /me and the server list at most once across the whole card', async () => {
    const requested = stubApi();
    await renderPage();

    await userEvent.click(screen.getByRole('tab', { name: 'Все' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(count(requested, '/api/v1/me')).toBe(0);
    expect(count(requested, '/api/v1/servers')).toBeLessThanOrEqual(1);
    expect(count(requested, `/api/v1/players/${PLAYER_ID}/role`)).toBe(1);
  });
});
