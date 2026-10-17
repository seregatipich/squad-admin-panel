import { moderationActions, players, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

import type { WorkerRconCommandOutcome } from '../../src/lib/rcon-worker-command.js';
import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

/**
 * A ban or kick is only recorded once worker-rcon confirmed it. When the
 * command could not be sent, was rejected or timed out, the route answers 502
 * `action_failed` with the reason, and neither the ledger nor the audit trail
 * claims an action that never happened.
 */

let h: IntegrationHarness;
let serverId: string;
let targetId: string;

function moderate(actionType: 'ban' | 'kick', cookie: string) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/players/${targetId}/moderation-actions`,
    headers: { cookie },
    payload: {
      server_id: serverId,
      action_type: actionType,
      reason: 'enforcement failure test',
      ...(actionType === 'ban' ? { ban_length: '0' } : {}),
    },
  });
}

async function ledgerRows() {
  return h.db.select().from(moderationActions).where(eq(moderationActions.playerId, targetId));
}

describeIfDb('POST /api/v1/players/:playerId/moderation-actions enforcement failure', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(189200) } });
    serverId = uuidv7();
    await h.db
      .insert(servers)
      .values({ id: serverId, displayName: 'Enforcement Failure', slug: `enf-${serverId}` });
    const [target] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(189201),
        canonicalName: 'EnforcementTarget',
        canonicalNameNormalized: 'enforcementtarget',
        eosId: 'eos-enforcement-target',
      })
      .returning({ id: players.id });
    if (!target) throw new Error('target seed failed');
    targetId = target.id;
  });

  beforeEach(() => {
    vi.mocked(sendRconCommandViaWorker).mockReset();
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('answers 502 worker_not_connected for a ban when worker-rcon is down and records nothing', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue({
      attempted: false,
      reason: 'worker_not_connected',
    });

    const res = await moderate('ban', await loginAsOwner(h));

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'action_failed', reason: 'worker_not_connected' });
    expect(await ledgerRows()).toEqual([]);
  });

  it('answers 502 with the worker error for a kick the worker rejected and records nothing', async () => {
    const rejected: WorkerRconCommandOutcome = {
      attempted: true,
      ok: false,
      requestId: 'req-rejected',
      reason: 'worker_rejected',
      stage: 'not_sent',
      detail: 'player not found on server',
      via: 'worker-rcon',
    };
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue(rejected);

    const res = await moderate('kick', await loginAsOwner(h));

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: 'action_failed',
      reason: 'worker_rejected',
      stage: 'not_sent',
      detail: 'player not found on server',
    });
    expect(await ledgerRows()).toEqual([]);
  });

  it('answers 502 timeout for a ban the worker never confirmed and records nothing', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue({
      attempted: true,
      ok: false,
      requestId: 'req-timeout',
      reason: 'timeout',
      stage: 'indeterminate',
      via: 'worker-rcon',
    });

    const res = await moderate('ban', await loginAsOwner(h));

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'action_failed', reason: 'timeout' });
    expect(await ledgerRows()).toEqual([]);
  });

  it('answers 502 worker_unavailable with the Redis detail when the command could not be queued', async () => {
    vi.mocked(sendRconCommandViaWorker).mockResolvedValue({
      attempted: false,
      reason: 'worker_unavailable',
      detail: 'ECONNREFUSED',
    });

    const res = await moderate('kick', await loginAsOwner(h));

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: 'action_failed', reason: 'worker_unavailable' });
    expect(await ledgerRows()).toEqual([]);
  });
});
