// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const invalidateReadCache = vi.hoisted(() => vi.fn());

vi.mock('@/lib/read-cache', () => ({ invalidateReadCache }));

import { BonusSection } from './BonusSection';

const PLAYER_ID = 'player-1';

function stubApi() {
  const writes: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === 'POST') writes.push(path);
      if (path.includes('/bonus-balance')) {
        return Promise.resolve(new Response(JSON.stringify({ balance: 100 }), { status: 200 }));
      }
      if (path.includes('/bonus-adjustments')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              player_id: PLAYER_ID,
              balance: 90,
              transaction: {
                id: 99,
                player_id: PLAYER_ID,
                amount: -10,
                type: 'adjust',
                reference_type: null,
                reference_id: null,
                comment: 'test',
                actor_player_id: null,
                created_at: '2026-07-01T12:00:00.000Z',
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (path.includes('/bonus-transactions')) {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 }),
        );
      }
      return Promise.reject(new Error(`unexpected fetch: ${path}`));
    }),
  );
  return writes;
}

async function openAdjustModal() {
  await waitFor(() => expect(screen.getByText('Корректировать баланс')).toBeInTheDocument());
  fireEvent.click(screen.getByText('Корректировать баланс'));
}

function submitAdjustment(amount: string) {
  fireEvent.change(screen.getByPlaceholderText('например, -50'), { target: { value: amount } });
  fireEvent.change(screen.getByPlaceholderText('причина корректировки'), {
    target: { value: 'test' },
  });
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Применить' }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  invalidateReadCache.mockClear();
});

describe('BonusSection — cached reads and amount bounds', () => {
  it("drops the player's cached reads after a balance adjustment", async () => {
    stubApi();
    render(<BonusSection playerId={PLAYER_ID} canManage canAssign />);
    await openAdjustModal();
    submitAdjustment('-10');

    await waitFor(() => expect(screen.getByText('90')).toBeInTheDocument());
    expect(invalidateReadCache).toHaveBeenCalledWith(`/api/v1/players/${PLAYER_ID}`);
  });

  // Regression: 1e20 passed the integer check and only failed server-side.
  it('refuses an amount beyond the server bound without sending it', async () => {
    const writes = stubApi();
    render(<BonusSection playerId={PLAYER_ID} canManage canAssign />);
    await openAdjustModal();
    submitAdjustment('1e20');

    expect(
      await screen.findByText('Сумма не может превышать 2147483647 по модулю.'),
    ).toBeInTheDocument();
    expect(writes).toHaveLength(0);
    expect(invalidateReadCache).not.toHaveBeenCalled();
  });
});
