/**
 * `rcon:roster` / `rcon:squads` write amplification: the ~25 KB roster used to
 * be re-SET every 2 s although nothing changed, and Redis appends each SET to
 * the AOF in full. Against a real Redis: an unchanged snapshot is refreshed in
 * place (fresh `polled_at`, renewed TTL, no new body), a changed one is
 * rewritten, and a vanished key is recreated as valid JSON rather than as the
 * zero-padded value a bare SETRANGE would leave.
 */
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import type { RconSquad } from '../../src/rcon/parse-list-squads.js';
import type { RosterEntry } from '../../src/rcon/roster.js';
import { StatusPublisher } from '../../src/rcon/supervisor/status-publisher.js';
import type { SupervisorOptions, Target } from '../../src/rcon/supervisor/types.js';

const REDIS_URL = process.env.REDIS_URL;

function makeEntries(count: number): RosterEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    rcon_id: index,
    eos_id: `eos-${index}`.padEnd(32, '0'),
    steam_id64: `76561198${String(index).padStart(9, '0')}`,
    name: `Player ${index}`,
    team_id: 1,
    squad_id: 1,
    is_leader: index === 0,
    role: 'Rifleman',
    first_seen_at: '2026-10-11T10:00:00.000Z',
  }));
}

const squads: RconSquad[] = [
  {
    team_id: 1,
    team_name: 'Team One',
    squad_id: 1,
    name: 'Alpha',
    size: 9,
    locked: false,
    creator_name: 'Player 0',
    creator_eos_id: null,
    creator_steam_id64: null,
    is_command_squad: false,
  },
];

describeIfRedis('StatusPublisher roster snapshot writes', () => {
  let redis: Redis;
  let serverId: string;
  let publisher: StatusPublisher;

  beforeAll(() => {
    redis = new Redis(REDIS_URL as string);
  });

  afterEach(async () => {
    await redis.del(`rcon:roster:${serverId}`, `rcon:squads:${serverId}`);
  });

  afterAll(async () => {
    await redis.quit();
  });

  function startPublisher(): void {
    serverId = randomUUID();
    const target = { serverId } as Target;
    publisher = new StatusPublisher(target, { redis } as unknown as SupervisorOptions);
  }

  it('sends the roster body once while the composition is unchanged, and keeps polled_at fresh', async () => {
    startPublisher();
    const setSpy = vi.spyOn(redis, 'set');
    const entries = makeEntries(80);

    await publisher.writeRoster(entries, '2026-10-11T10:00:00.000Z');
    await publisher.writeRoster(entries, '2026-10-11T10:00:02.000Z');
    await publisher.writeRoster(entries, '2026-10-11T10:00:04.000Z');

    const rosterSets = setSpy.mock.calls.filter(([key]) => key === `rcon:roster:${serverId}`);
    setSpy.mockRestore();
    expect(rosterSets).toHaveLength(1);

    const stored = JSON.parse((await redis.get(`rcon:roster:${serverId}`)) as string);
    expect(stored).toEqual({
      server_id: serverId,
      polled_at: '2026-10-11T10:00:04.000Z',
      players: entries,
    });
    expect(await redis.ttl(`rcon:roster:${serverId}`)).toBeGreaterThan(85);
  });

  it('renews the TTL of an unchanged snapshot', async () => {
    startPublisher();
    const entries = makeEntries(3);
    await publisher.writeRoster(entries, '2026-10-11T10:00:00.000Z');
    await redis.expire(`rcon:roster:${serverId}`, 5);

    await publisher.writeRoster(entries, '2026-10-11T10:00:02.000Z');

    expect(await redis.ttl(`rcon:roster:${serverId}`)).toBeGreaterThan(85);
  });

  it('rewrites the body as soon as the composition changes', async () => {
    startPublisher();
    await publisher.writeRoster(makeEntries(3), '2026-10-11T10:00:00.000Z');
    const moved = makeEntries(3);
    moved[1] = { ...moved[1], squad_id: 2 } as RosterEntry;

    await publisher.writeRoster(moved, '2026-10-11T10:00:02.000Z');

    const stored = JSON.parse((await redis.get(`rcon:roster:${serverId}`)) as string);
    expect(stored.polled_at).toBe('2026-10-11T10:00:02.000Z');
    expect(stored.players).toEqual(moved);
  });

  it('recreates a snapshot that expired or was deleted between writes as valid JSON', async () => {
    startPublisher();
    const entries = makeEntries(3);
    await publisher.writeRoster(entries, '2026-10-11T10:00:00.000Z');
    await redis.del(`rcon:roster:${serverId}`);

    await publisher.writeRoster(entries, '2026-10-11T10:00:02.000Z');

    const stored = JSON.parse((await redis.get(`rcon:roster:${serverId}`)) as string);
    expect(stored).toEqual({
      server_id: serverId,
      polled_at: '2026-10-11T10:00:02.000Z',
      players: entries,
    });
  });

  it('treats squads the same way', async () => {
    startPublisher();
    const setSpy = vi.spyOn(redis, 'set');

    await publisher.writeSquads(squads, '2026-10-11T10:00:00.000Z');
    await publisher.writeSquads(squads, '2026-10-11T10:00:02.000Z');

    const squadSets = setSpy.mock.calls.filter(([key]) => key === `rcon:squads:${serverId}`);
    setSpy.mockRestore();
    expect(squadSets).toHaveLength(1);
    const stored = JSON.parse((await redis.get(`rcon:squads:${serverId}`)) as string);
    expect(stored).toEqual({
      server_id: serverId,
      polled_at: '2026-10-11T10:00:02.000Z',
      squads,
    });
  });

  it('falls back to a full write when Redis fails once, without throwing', async () => {
    startPublisher();
    const entries = makeEntries(2);
    await publisher.writeRoster(entries, '2026-10-11T10:00:00.000Z');
    const evalSpy = vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('connection lost'));

    await expect(
      publisher.writeRoster(entries, '2026-10-11T10:00:02.000Z'),
    ).resolves.toBeUndefined();
    evalSpy.mockRestore();

    const stored = JSON.parse((await redis.get(`rcon:roster:${serverId}`)) as string);
    expect(stored.polled_at).toBe('2026-10-11T10:00:00.000Z');
    await publisher.writeRoster(entries, '2026-10-11T10:00:04.000Z');
    const afterRecovery = JSON.parse((await redis.get(`rcon:roster:${serverId}`)) as string);
    expect(afterRecovery.polled_at).toBe('2026-10-11T10:00:04.000Z');
  });
});
