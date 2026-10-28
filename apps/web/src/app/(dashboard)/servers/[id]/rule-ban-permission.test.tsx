// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import { PlayerActionCard } from './PlayerActionCard';
import { BAN_SUBJECT_OPTIONS, QuickModerationDialog } from './QuickModerationDialog';
import type { RosterPlayer } from './roster-format';

const PLAYER: RosterPlayer = {
  player_id: '019e2000-0000-7000-8000-0000000000bb',
  rcon_id: 1,
  eos_id: 'eos-target',
  steam_id64: '76561198000000002',
  name: 'Target',
  team_id: 1,
  squad_id: 2,
  is_leader: false,
  role: null,
  first_seen_at: null,
};

const RULE_OPTIONS = BAN_SUBJECT_OPTIONS.filter(
  (option) => option.value === 'nick' || option.value === 'ip',
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderCard(panelPermissions: string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(json({}))),
  );
  render(
    <PlayerActionCard
      player={PLAYER}
      serverId="srv-1"
      canChat={false}
      canSquadActions={false}
      onSquadAction={() => {}}
      abilities={{ warn: true, kick: true, ban: true }}
      panelPermissions={panelPermissions}
      canViewCombat={false}
      onClose={() => {}}
      onQuickAction={() => {}}
      onMessage={() => {}}
    />,
  );
  await act(async () => {});
}

function renderDialog(permissions: string[], banSubject?: 'nick' | 'ip') {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('[]', { status: 200 }))),
  );
  render(
    <QuickModerationDialog
      serverId="srv-1"
      request={{
        action: 'ban',
        target: { playerId: 'p-1', name: 'Target' },
        ...(banSubject ? { banSubject } : {}),
      }}
      permissions={permissions}
      onClose={() => {}}
      onApplied={() => {}}
    />,
  );
}

describe('the nick and IP rule ban needs mod:ban_perm', () => {
  it('hides «Забанить по нику» from a user with only mod:ban_temp', async () => {
    await renderCard(['player:view', 'mod:ban_temp']);

    expect(screen.getByRole('button', { name: 'Забанить' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Забанить по нику' })).not.toBeInTheDocument();
  });

  it('shows «Забанить по нику» to a user with mod:ban_perm', async () => {
    await renderCard(['player:view', 'mod:ban_perm']);

    expect(screen.getByRole('button', { name: 'Забанить по нику' })).toBeInTheDocument();
  });

  it('offers no nick or IP subject in the dialog to a user with only mod:ban_temp', async () => {
    renderDialog(['mod:ban_temp']);

    expect(await screen.findByLabelText('EOS ID')).toBeInTheDocument();
    for (const option of RULE_OPTIONS) {
      expect(screen.queryByLabelText(option.label)).not.toBeInTheDocument();
    }
  });

  it('offers the nick and IP subjects in the dialog to a user with mod:ban_perm', async () => {
    renderDialog(['mod:ban_temp', 'mod:ban_perm']);

    for (const option of RULE_OPTIONS) {
      expect(await screen.findByLabelText(option.label)).toBeInTheDocument();
    }
  });

  it.each(['nick', 'ip'] as const)(
    'falls back to EOS when a mod:ban_temp-only user opens the dialog for the %s subject',
    async (banSubject) => {
      renderDialog(['mod:ban_temp'], banSubject);

      const eos = (await screen.findByLabelText('EOS ID')) as HTMLInputElement;
      expect(eos.checked).toBe(true);
      for (const option of RULE_OPTIONS) {
        expect(screen.queryByLabelText(option.label)).not.toBeInTheDocument();
      }
    },
  );
});
