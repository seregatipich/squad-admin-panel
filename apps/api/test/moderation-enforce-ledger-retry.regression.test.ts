import type { FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/rcon-worker-command.js', () => ({
  sendRconCommandViaWorker: vi.fn(async () => ({
    attempted: true,
    ok: true,
    requestId: 'req-1',
    response: '',
    reply: { verdict: 'unknown' },
    outcome: 'unconfirmed',
    via: 'worker-rcon',
  })),
}));

const { enforceModerationAction } = await import('../src/lib/moderation-enforce.js');

const input = {
  serverId: '0197a0a0-0000-7000-8000-000000000001',
  playerId: '0197a0a0-0000-7000-8000-000000000002',
  identity: { eosId: null, steamId64: '76561198000000001', name: 'Target' },
  actionType: 'kick' as const,
  reason: 'test',
  banLength: '0',
  actorPlayerId: '0197a0a0-0000-7000-8000-000000000003',
  actorName: 'Admin',
};

/** An app whose ledger transaction fails `failures` times before it commits. */
function appWithFlakyLedger(failures: number) {
  let calls = 0;
  const transaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
    calls++;
    if (calls <= failures) throw new Error('connection terminated');
    const tx = {
      insert: () => ({
        values: () => ({ returning: async () => [{ id: '0197a0a0-0000-7000-8000-000000000009' }] }),
      }),
    };
    return work(tx);
  });
  const log = { warn: vi.fn(), error: vi.fn() };
  const app = {
    db: { transaction },
    redis: { xadd: vi.fn(async () => '1-0') },
    log,
  } as unknown as FastifyInstance;
  return { app, transaction, log };
}

describe('enforceModerationAction when the ledger write fails after the game applied the action', () => {
  it('retries the ledger transaction so a transient fault does not drop the row', async () => {
    const { app, transaction } = appWithFlakyLedger(1);

    const result = await enforceModerationAction(app, input);

    expect(result.ok).toBe(true);
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('logs the unrecorded action with its identifiers before rethrowing once retries are spent', async () => {
    const { app, log } = appWithFlakyLedger(10);

    await expect(enforceModerationAction(app, input)).rejects.toThrow('connection terminated');

    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        server_id: input.serverId,
        player_id: input.playerId,
        action_type: 'kick',
        rcon_request_id: 'req-1',
      }),
      expect.stringContaining('ledger'),
    );
  });
});
