// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssignRoleSheet } from './AssignRoleSheet';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const HIT = {
  id: 'p-1',
  steam_id64: '76561198000000001',
  canonical_name: 'Волк',
  eos_id: null,
  last_seen_at: null,
  clan_id: null,
  clan_name: null,
};

describe('AssignRoleSheet — search hints (§2.F, W2)', () => {
  it('puts the ID on its own line and shows the current role badge', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        const body = url.includes('/api/v1/players?q=') ? { items: [HIT], total: 1 } : [];
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }),
    );
    render(
      <AssignRoleSheet
        initialPlayer={null}
        knownRoles={new Map([['p-1', { name: 'Admin', color: 'crit' }]])}
        onClose={() => {}}
        onAssigned={() => {}}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText('ник или SteamID64'), {
      target: { value: 'Во' },
    });
    const hint = await screen.findByRole('button', { name: /Волк/ }, { timeout: 2000 });
    const nick = within(hint).getByText('Волк');
    const id = within(hint).getByText('76561198000000001');
    expect(nick.parentElement).toBe(id.parentElement);
    expect(id.className).toContain('font-mono');
    expect(within(hint).getByText('Admin')).toBeInTheDocument();
  });
});
