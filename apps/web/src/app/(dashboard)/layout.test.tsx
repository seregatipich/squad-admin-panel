import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => ({ value: 'x' }), has: () => true }),
}));
// Mirrors Next's real `redirect`, which throws to abort rendering — without
// that the guard under test would fall through and render the admin shell
// anyway, so the assertion would pass for the wrong reason.
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));
vi.mock('@/lib/dal', () => ({
  requireSession: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn(),
}));
vi.mock('@/components/connection-banner', () => ({
  ConnectionBanner: () => null,
}));
vi.mock('@/components/DashboardShell', () => ({
  DashboardShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/CommandPalette', () => ({
  CommandPalette: () => null,
}));

import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { requireSession } from '@/lib/dal';
import { MeProvider } from '@/lib/me-context';
import DashboardLayout from './layout';

const redirectMock = vi.mocked(redirect);
const requireSessionMock = vi.mocked(requireSession);
const apiFetchMock = vi.mocked(apiFetch);

function session(permissions: string[]) {
  return {
    player_id: 'player-1',
    steam_id64: '76561198000000001',
    canonical_name: 'TestUser',
    avatar_url: null,
    permissions,
    squad_permissions: [],
  };
}

beforeEach(() => {
  redirectMock.mockClear();
  requireSessionMock.mockReset();
  apiFetchMock.mockReset();
  apiFetchMock.mockResolvedValue({ setup_completed: true });
});

describe('DashboardLayout', () => {
  it('is a valid async function component', () => {
    expect(DashboardLayout).toBeDefined();
    expect(typeof DashboardLayout).toBe('function');
  });

  // A session is possible without `panel_access` and `GET /api/v1/me` is `selfService`, so
  // `requireSession()` alone does not prove the caller may see the panel.
  it('sends a panel-less self-service session to /me', async () => {
    requireSessionMock.mockResolvedValue(session([]));
    await expect(DashboardLayout({ children: null })).rejects.toThrow(/NEXT_REDIRECT/);
    expect(redirectMock).toHaveBeenCalledWith('/me');
  });

  it('renders the shell for a session that holds panel permissions', async () => {
    requireSessionMock.mockResolvedValue(session(['servers.view']));
    await expect(DashboardLayout({ children: null })).resolves.toBeTruthy();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  // garnison-backend has no `/setup/status`; the shell must not ask for it.
  it('never reads a setup status', async () => {
    requireSessionMock.mockResolvedValue(session(['servers.view']));
    await expect(DashboardLayout({ children: null })).resolves.toBeTruthy();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('sends a session without panel permissions to /me', async () => {
    requireSessionMock.mockResolvedValue(session([]));
    await expect(DashboardLayout({ children: null })).rejects.toThrow('NEXT_REDIRECT:/me');
  });

  it('hands the resolved session to the pages through MeProvider', async () => {
    const resolved = session(['servers.view']);
    requireSessionMock.mockResolvedValue(resolved);
    const tree = (await DashboardLayout({ children: <p>страница</p> })) as {
      props: { children: unknown };
    };

    const found: { initialMe?: unknown }[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      if (typeof node !== 'object' || node === null || !('props' in node)) return;
      const element = node as { type: unknown; props: { initialMe?: unknown; children?: unknown } };
      if (element.type === MeProvider) found.push(element.props);
      walk(element.props.children);
    };
    walk(tree);

    expect(found).toHaveLength(1);
    expect(found[0]?.initialMe).toBe(resolved);
  });
});
