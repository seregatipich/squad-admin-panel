// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockPathname = vi.fn(() => '/dashboard');
vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname(),
  useSearchParams: () => new URLSearchParams(),
}));
const SERVERS = [
  {
    id: 'a',
    display_name: 'Северная бригада | Narva',
    status: 'running',
    player_count: 99,
    a2s_status: { players: 100, max_players: 100, map: 'Narva_RAAS_v1' },
  },
  { id: 'b', display_name: 'Учебный полигон', status: 'stopped', player_count: null },
];
const mockRead = vi.fn((path: string | null) => ({
  data: path ? { items: SERVERS } : null,
  loading: false,
  error: null,
  refresh: async () => {},
}));
vi.mock('@/lib/use-polled-resource', () => ({
  useCachedResource: (path: string | null) => mockRead(path),
}));

import { SidebarProvider } from '@/components/shadcn/sidebar';
import { SidebarServerSwitcher, switcherMeta } from './SidebarServerSwitcher';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderSwitcher(permissions: string[]) {
  return render(
    <SidebarProvider>
      <SidebarServerSwitcher permissions={permissions} />
    </SidebarProvider>,
  );
}

describe('SidebarServerSwitcher (§3.2, W3)', () => {
  it('shows the open server with its online and layer', () => {
    mockPathname.mockReturnValue('/servers/a/settings');
    renderSwitcher(['server:view']);
    const trigger = screen.getByRole('button', {
      name: 'Переключатель серверов: Северная бригада | Narva',
    });
    expect(trigger).toHaveTextContent('100/100 · Narva_RAAS_v1');
  });

  it('remembers the last open server on pages outside a server', () => {
    window.localStorage.setItem('squad.sidebar.server', 'b');
    mockPathname.mockReturnValue('/dashboard');
    renderSwitcher(['server:view']);
    expect(
      screen.getByRole('button', { name: 'Переключатель серверов: Учебный полигон' }),
    ).toBeInTheDocument();
  });

  it('is absent without server:view and does not fetch', () => {
    mockRead.mockClear();
    renderSwitcher([]);
    expect(screen.queryByRole('button', { name: /Переключатель серверов/ })).toBeNull();
    expect(mockRead).toHaveBeenCalledWith(null);
  });

  it('prints no online for a stopped server', () => {
    expect(switcherMeta({ id: 'b', display_name: 'x', status: 'stopped', player_count: 5 })).toBe(
      '',
    );
  });
});
