import type { DatabaseClient } from '@squad/db';
import type Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { notifyReporter } from '../src/lib/report-notify.js';

const OPTS = {
  serverId: 'srv-1',
  reporterPlayerId: 'player-1',
  template: 'resolved' as const,
  actorPlayerId: null,
};

function dbReturning(rows: unknown[] | Error): DatabaseClient {
  const limit =
    rows instanceof Error ? vi.fn().mockRejectedValue(rows) : vi.fn().mockResolvedValue(rows);
  return {
    select: () => ({ from: () => ({ where: () => ({ limit }) }) }),
  } as unknown as DatabaseClient;
}

describe('notifyReporter keeps its "never throws" contract (#66)', () => {
  it('reports a database failure as an outcome', async () => {
    const redis = { get: vi.fn() } as unknown as Redis;
    const outcome = await notifyReporter(dbReturning(new Error('db down')), redis, OPTS);
    expect(outcome).toEqual({ attempted: false, notified: false, reason: 'lookup_failed' });
  });

  it('reports a Redis failure on the roster read as an outcome', async () => {
    const db = dbReturning([{ id: 'player-1', eosId: 'eos-1', steamId64: 76561198000000001n }]);
    const redis = { get: vi.fn().mockRejectedValue(new Error('redis down')) } as unknown as Redis;
    const outcome = await notifyReporter(db, redis, OPTS);
    expect(outcome).toEqual({ attempted: false, notified: false, reason: 'lookup_failed' });
  });

  it('reports a Redis failure inside the worker handoff as worker_unavailable', async () => {
    const db = dbReturning([{ id: 'player-1', eosId: 'eos-1', steamId64: 76561198000000001n }]);
    // parseStoredRoster (#318) only accepts a fully formed snapshot.
    const roster = JSON.stringify({
      server_id: OPTS.serverId,
      polled_at: '2026-01-01T00:00:00.000Z',
      players: [
        {
          rcon_id: 1,
          eos_id: 'eos-1',
          steam_id64: null,
          name: 'Reporter',
          team_id: 1,
          squad_id: null,
          is_leader: false,
          role: null,
          first_seen_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    const redis = {
      get: vi.fn((key: string) =>
        key.startsWith('rcon:roster:')
          ? Promise.resolve(roster)
          : Promise.reject(new Error('down')),
      ),
    } as unknown as Redis;
    const outcome = await notifyReporter(db, redis, OPTS);
    expect(outcome).toEqual({ attempted: true, notified: false, reason: 'worker_unavailable' });
  });

  it('does not report the reporter as notified when the game rejected the warn (#182)', async () => {
    const db = dbReturning([{ id: 'player-1', eosId: 'eos-1', steamId64: 76561198000000001n }]);
    const roster = JSON.stringify({
      server_id: OPTS.serverId,
      polled_at: '2026-01-01T00:00:00.000Z',
      players: [
        {
          rcon_id: 1,
          eos_id: 'eos-1',
          steam_id64: null,
          name: 'Reporter',
          team_id: 1,
          squad_id: null,
          is_leader: false,
          role: null,
          first_seen_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    const rejection = JSON.stringify({
      ok: true,
      server_id: OPTS.serverId,
      request_id: 'req-1',
      command: 'AdminWarn',
      response: 'ERROR: Unable to find player with name or id (eos-1)',
      completed_at: '2026-01-01T00:00:01.000Z',
      duration_ms: 1,
    });
    const redis = {
      get: vi.fn((key: string) => {
        if (key.startsWith('rcon:roster:')) return Promise.resolve(roster);
        if (key.startsWith('rcon:status:')) return Promise.resolve('{"state":"connected"}');
        return Promise.resolve(rejection);
      }),
      xadd: vi.fn().mockResolvedValue('1-0'),
      del: vi.fn().mockResolvedValue(1),
    } as unknown as Redis;

    const outcome = await notifyReporter(db, redis, OPTS);

    expect(outcome).toEqual({ attempted: true, notified: false, reason: 'game_rejected' });
  });
});
