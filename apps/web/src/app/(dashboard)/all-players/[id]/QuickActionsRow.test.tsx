// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const invalidateReadCache = vi.hoisted(() => vi.fn());

vi.mock('@/lib/read-cache', () => ({ invalidateReadCache }));
vi.mock('../../servers/[id]/QuickModerationDialog', () => ({
  quickAbilities: () => ({ warn: true, kick: true, ban: true }),
  QuickModerationDialog: ({ onApplied }: { onApplied: () => void }) => (
    <button type="button" onClick={onApplied}>
      диалог применить
    </button>
  ),
}));

import { QuickActionsRow } from './QuickActionsRow';

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';

function renderRow() {
  render(
    <QuickActionsRow
      playerId={PLAYER_ID}
      name="Alpha"
      permissions={['mod:warn']}
      canBanNick={false}
      onBanNick={() => {}}
    />,
  );
}

function stubPresence(responses: Array<Response | Error>) {
  const queue = [...responses];
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      const next = queue.shift();
      if (!next) return Promise.reject(new Error('no response queued'));
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    }),
  );
}

const online = () =>
  new Response(
    JSON.stringify({
      sessions: [{ server_id: 'srv-1', server_name: 'Deadline Training', disconnected_at: null }],
    }),
    { status: 200 },
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  invalidateReadCache.mockClear();
});

describe('QuickActionsRow', () => {
  it('reports an offline player as offline', async () => {
    stubPresence([new Response(JSON.stringify({ sessions: [] }), { status: 200 })]);
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: /Предупредить/ }));
    expect(await screen.findByText(/Игрок сейчас оффлайн/)).toBeInTheDocument();
  });

  // Regression: any presence failure was reported as «Игрок сейчас оффлайн»
  // with no way to retry, which blocked warn/kick/ban on a transient error.
  it('tells a failed presence check apart from offline and retries it', async () => {
    stubPresence([new Response('{}', { status: 500 }), online()]);
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: /Предупредить/ }));

    expect(
      await screen.findByText(/Не удалось определить, на сервере ли игрок/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Игрок сейчас оффлайн/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByRole('button', { name: 'диалог применить' })).toBeInTheDocument();
    expect(screen.queryByText(/Не удалось определить/)).not.toBeInTheDocument();
  });

  it('drops the cached reads of the player after an applied action', async () => {
    stubPresence([online()]);
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: /Предупредить/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'диалог применить' }));

    expect(invalidateReadCache).toHaveBeenCalledWith(`/api/v1/players/${PLAYER_ID}`);
  });
});
