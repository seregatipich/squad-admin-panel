import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { events } from '@squad/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from '../src/protocol.js';
import { RconSupervisor, type Target } from '../src/supervisor.js';

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as never;
}

function makeRedis() {
  return {
    set: vi.fn().mockResolvedValue('OK'),
    eval: vi.fn().mockResolvedValue(1),
    publish: vi.fn().mockResolvedValue(0),
    xadd: vi.fn().mockResolvedValue('0-0'),
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn().mockResolvedValue(null),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
    get: vi.fn().mockResolvedValue(null),
    xack: vi.fn().mockResolvedValue(1),
  } as never;
}

function makeDb() {
  return {} as never;
}

const target: Target = {
  serverId: 'srv-001',
  host: '127.0.0.1',
  port: 29100,
  queryPort: 27165,
  tickrate: 50,
  password: 'testpass',
};

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function makePollingRconServer(): Promise<{
  server: Server;
  port: number;
  commands: string[];
  responses: Record<string, string>;
}> {
  const commands: string[] = [];
  const responses: Record<string, string> = {
    ListPlayers:
      '----- Active Players -----\n----- Recently Disconnected Players [Max of 15] -----',
    ListSquads: [
      'Team ID: 1 (United States Army)',
      'ID: 1 | Name: INF | Size: 9 | Locked: False | Creator Name: Alpha | Creator Online IDs: EOS: abcdef0123456789abcdef0123456789 steam: 76561198012345678',
    ].join('\n'),
    ShowServerInfo: JSON.stringify({
      MapName_s: 'Gorodok_RAAS_v1',
      GameMode_s: 'RAAS',
      ServerTickRate: 49.7,
      PublicQueue_I: '7',
      LICENSEDSERVER_b: true,
      Password_b: false,
    }),
    ShowNextMap: 'Next level is Fallujah, layer is Fallujah_RAAS_v1',
  };

  return new Promise((resolve) => {
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      const writePacket = (id: number, body: string, type = SERVERDATA_RESPONSE_VALUE) => {
        if (!sock.destroyed) sock.write(encodePacket({ id, type, body }));
      };

      sock.on('error', () => undefined);
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type === SERVERDATA_AUTH) {
            writePacket(packet.id, '');
            writePacket(packet.id, '', SERVERDATA_AUTH_RESPONSE);
            continue;
          }

          if (packet.type !== SERVERDATA_EXECCOMMAND) continue;
          if (packet.body === '') {
            writePacket(packet.id, '');
            continue;
          }

          commands.push(packet.body);
          writePacket(packet.id, responses[packet.body] ?? '');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port, commands, responses });
    });
  });
}

describe('RconSupervisor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts a per-server supervisor on reconcile', async () => {
    const supervisor = new RconSupervisor({ db: makeDb(), redis: makeRedis(), log: makeLogger() });
    expect(supervisor.size()).toBe(0);
    await supervisor.reconcile([target]);
    expect(supervisor.size()).toBe(1);
    await supervisor.stop();
    expect(supervisor.size()).toBe(0);
  });

  it('removes stopped target on reconcile', async () => {
    const supervisor = new RconSupervisor({ db: makeDb(), redis: makeRedis(), log: makeLogger() });
    await supervisor.reconcile([target]);
    expect(supervisor.size()).toBe(1);
    await supervisor.reconcile([]);
    expect(supervisor.size()).toBe(0);
  });

  it('does not re-add existing target on repeated reconcile', async () => {
    const supervisor = new RconSupervisor({ db: makeDb(), redis: makeRedis(), log: makeLogger() });
    await supervisor.reconcile([target]);
    const sizeBefore = supervisor.size();
    await supervisor.reconcile([target]);
    expect(supervisor.size()).toBe(sizeBefore);
    await supervisor.stop();
  });
});

describe('RconSupervisor polling', () => {
  it('polls ListSquads and ShowNextMap and writes the squad cache', async () => {
    const { server, port, commands } = await makePollingRconServer();
    const redis = makeRedis() as unknown as {
      set: ReturnType<typeof vi.fn>;
      publish: ReturnType<typeof vi.fn>;
      xadd: ReturnType<typeof vi.fn>;
    };
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 25,
    });
    const liveTarget: Target = {
      ...target,
      serverId: 'srv-poll',
      port,
      queryPort: port + 1000,
    };

    try {
      await supervisor.reconcile([liveTarget]);

      const deadline = Date.now() + 3000;
      type SquadsPayload = { squads: Array<{ name: string; team_id: number; size: number }> };
      type StatusPayload = {
        state?: string;
        next_layer?: string;
        squad_count?: number;
        public_queue?: number;
        licensed_server?: boolean;
        password_protected?: boolean;
      };
      let squadsPayload: SquadsPayload | null = null;
      let statusPayload: StatusPayload | null = null;

      while (Date.now() < deadline && (!squadsPayload || !statusPayload?.squad_count)) {
        await sleep(25);
        for (const call of redis.set.mock.calls) {
          const [key, value] = call;
          if (key === 'rcon:squads:srv-poll' && typeof value === 'string') {
            squadsPayload = JSON.parse(value) as SquadsPayload;
          }
          if (key === 'rcon:status:srv-poll' && typeof value === 'string') {
            const parsed = JSON.parse(value) as StatusPayload;
            if (parsed?.state === 'connected' && parsed.squad_count) statusPayload = parsed;
          }
        }
      }

      expect(commands).toEqual(
        expect.arrayContaining(['ListPlayers', 'ListSquads', 'ShowServerInfo', 'ShowNextMap']),
      );
      expect(squadsPayload?.squads[0]).toMatchObject({
        name: 'INF',
        team_id: 1,
        size: 9,
      });
      expect(statusPayload).toMatchObject({
        next_layer: 'Fallujah_RAAS_v1',
        squad_count: 1,
        // DISCORD-6 (#153): the Discord status channel renders {players}x{queue},
        // so the parsed PublicQueue_I has to reach the rcon:status cache.
        public_queue: 7,
        // Squad 10.x lists servers through EOS and no longer answers A2S, so the
        // licence flags are what the panel shows about the listing (#127).
        licensed_server: true,
        password_protected: false,
      });
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 5000);
});

describe('RconSupervisor roster refresh', () => {
  it('refreshes the roster on its own fast cadence, without the full poll or the database', async () => {
    // Полный опрос отодвинут за горизонт теста: всё, что произойдёт ниже, —
    // работа быстрого обновления состава. `makeDb()` возвращает пустой
    // объект, поэтому любое обращение к базе из этого пути упало бы здесь.
    const { server, port, commands } = await makePollingRconServer();
    const redis = makeRedis() as unknown as {
      set: ReturnType<typeof vi.fn>;
      eval: ReturnType<typeof vi.fn>;
      publish: ReturnType<typeof vi.fn>;
    };
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 600_000,
      rosterIntervalMs: 25,
      infoIntervalMs: 600_000,
    });
    const liveTarget: Target = {
      ...target,
      serverId: 'srv-roster',
      port,
      queryPort: port + 1000,
    };

    try {
      await supervisor.reconcile([liveTarget]);

      const deadline = Date.now() + 3000;
      const rosterSets = () =>
        redis.set.mock.calls.filter(([key]) => key === 'rcon:roster:srv-roster').length;
      const rosterRefreshes = () =>
        redis.eval.mock.calls.filter((call) => call[2] === 'rcon:roster:srv-roster').length;
      while (Date.now() < deadline && rosterSets() + rosterRefreshes() < 3) {
        await sleep(25);
      }

      // Несколько обновлений за три секунды — это и есть «без задержек».
      expect(rosterSets() + rosterRefreshes()).toBeGreaterThanOrEqual(3);
      // The fixture's roster never changes, so only the first write sends the
      // body; the rest refresh polled_at and the TTL in place (the ~25 KB
      // snapshot was re-SET every 2 s before, ~1 GB/day of AOF per server).
      expect(rosterSets()).toBe(1);
      expect(rosterRefreshes()).toBeGreaterThanOrEqual(2);
      // The fixture's ListPlayers response never changes between polls, so
      // the composition-dedup guard (#615) must have suppressed every
      // publish after the first — otherwise every open server page would be
      // an effectively-2s poll dressed up as an event.
      const rosterEvents = redis.publish.mock.calls.filter(
        ([channel, payload]) => channel === 'live-bus' && String(payload).includes('"rcon.roster"'),
      ).length;
      expect(rosterEvents).toBe(1);
      expect(
        redis.set.mock.calls.filter(([key]) => key === 'rcon:squads:srv-roster').length +
          redis.eval.mock.calls.filter((call) => call[2] === 'rcon:squads:srv-roster').length,
      ).toBeGreaterThanOrEqual(2);

      // Тяжёлая часть тика (A2S, запись игроков в базу) на этой частоте не
      // выполняется: `makeDb()` — пустой объект, и любое обращение к базе
      // уронило бы обновление. Карта и тикрейт читаются отдельно (см. тесты
      // server-info ниже), один раз сразу после подключения.
      expect(commands).toEqual(expect.arrayContaining(['ListPlayers', 'ListSquads']));
      const rosterReads = commands.filter((c) => c === 'ListPlayers').length;
      expect(commands.filter((c) => c === 'ShowServerInfo').length).toBeLessThan(rosterReads);
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 5000);

  it('publishes rcon.roster again once the composition actually changes (#615)', async () => {
    const { server, port, responses } = await makePollingRconServer();
    const redis = makeRedis() as unknown as {
      set: ReturnType<typeof vi.fn>;
      publish: ReturnType<typeof vi.fn>;
    };
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 600_000,
      rosterIntervalMs: 25,
      infoIntervalMs: 600_000,
    });
    const liveTarget: Target = {
      ...target,
      serverId: 'srv-roster-change',
      port,
      queryPort: port + 1000,
    };

    function rosterEventCount(): number {
      return redis.publish.mock.calls.filter(
        ([channel, payload]) => channel === 'live-bus' && String(payload).includes('"rcon.roster"'),
      ).length;
    }

    try {
      await supervisor.reconcile([liveTarget]);

      // Several polls of an empty roster: exactly one publish, same as the
      // dedup test above.
      const emptyDeadline = Date.now() + 1500;
      while (Date.now() < emptyDeadline && rosterEventCount() < 1) await sleep(25);
      await sleep(150);
      expect(rosterEventCount()).toBe(1);

      // A player joins — the fixture's next ListPlayers response reflects
      // it, and this must be published even though the interval and every
      // other field stayed the same.
      responses.ListPlayers =
        '----- Active Players -----\n' +
        'ID: 0 | Online IDs: EOS: abcdef0123456789abcdef0123456789 steam: 76561198012345678 | Name: Alpha | Team ID: 1 | Squad ID: 2 | Is Leader: True | Role: USA_Rifleman_01\n' +
        '----- Recently Disconnected Players [Max of 15] -----';

      const joinDeadline = Date.now() + 1500;
      while (Date.now() < joinDeadline && rosterEventCount() < 2) await sleep(25);
      expect(rosterEventCount()).toBe(2);

      // Composition unchanged again — no further publishes accumulate.
      await sleep(150);
      expect(rosterEventCount()).toBe(2);
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 5000);

  it('emits rcon.players_polled with the player count only, not the roster', async () => {
    const { server, port, responses } = await makePollingRconServer();
    responses.ListPlayers = [
      '----- Active Players -----',
      'ID: 0 | Online IDs: EOS: 00000000000000000000000000000000 steam: 76561198000000001 | Name: P0 | Team ID: 1 | Squad ID: 1 | Is Leader: True | Role: Rifleman',
      'ID: 1 | Online IDs: EOS: 00000000000000000000000000000001 steam: 76561198000000002 | Name: P1 | Team ID: 2 | Squad ID: N/A | Is Leader: False | Role: Medic',
      '----- Recently Disconnected Players [Max of 15] -----',
    ].join('\n');
    const redis = makeRedis() as unknown as { xadd: ReturnType<typeof vi.fn> };
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 25,
    });
    const polledEnvelopes = () =>
      redis.xadd.mock.calls
        .filter(([stream]) => stream === 'events:server:srv-polled')
        .map((call) => JSON.parse(String(call[6])) as { type: string; payload: object })
        .filter((envelope) => envelope.type === 'rcon.players_polled');

    try {
      await supervisor.reconcile([
        { ...target, serverId: 'srv-polled', port, queryPort: port + 1000 },
      ]);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && polledEnvelopes().length === 0) await sleep(25);

      const [envelope] = polledEnvelopes();
      expect(envelope?.payload).toEqual({
        player_count: 2,
        polled_at: expect.any(String),
        latency_ms: expect.any(Number),
      });
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 5000);

  it('stops the refresh with the supervisor', async () => {
    const { server, port } = await makePollingRconServer();
    const redis = makeRedis() as unknown as {
      set: ReturnType<typeof vi.fn>;
      eval: ReturnType<typeof vi.fn>;
    };
    const rosterWrites = () =>
      redis.set.mock.calls.filter(([key]) => key === 'rcon:roster:srv-stop').length +
      redis.eval.mock.calls.filter((call) => call[2] === 'rcon:roster:srv-stop').length;
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 600_000,
      rosterIntervalMs: 25,
    });

    try {
      await supervisor.reconcile([
        { ...target, serverId: 'srv-stop', port, queryPort: port + 1000 },
      ]);
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && rosterWrites() < 2) {
        await sleep(25);
      }
      await supervisor.stop();
      const afterStop = rosterWrites();
      expect(afterStop).toBeGreaterThanOrEqual(2);
      await sleep(120);
      expect(rosterWrites()).toBe(afterStop);
    } finally {
      await closeServer(server);
    }
  }, 5000);
});

/**
 * Fake RCON server for seeding-transition tests: unlike
 * `makePollingRconServer`, `ListPlayers` reflects a mutable player count
 * (`state.playerCount`) so a test can drive the supervisor through a real
 * live -> seeding crossing across multiple polls.
 */
function makeSeedingRconServer(state: {
  playerCount: number;
  mapName: string;
}): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      const writePacket = (id: number, body: string, type = SERVERDATA_RESPONSE_VALUE) => {
        if (!sock.destroyed) sock.write(encodePacket({ id, type, body }));
      };

      sock.on('error', () => undefined);
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type === SERVERDATA_AUTH) {
            writePacket(packet.id, '');
            writePacket(packet.id, '', SERVERDATA_AUTH_RESPONSE);
            continue;
          }
          if (packet.type !== SERVERDATA_EXECCOMMAND) continue;
          if (packet.body === '') {
            writePacket(packet.id, '');
            continue;
          }
          if (packet.body === 'ListPlayers') {
            const lines = ['----- Active Players -----'];
            for (let i = 0; i < state.playerCount; i++) {
              const steamId = `76561198${String(i).padStart(9, '0')}`;
              lines.push(
                `ID: ${i} | Online IDs: EOS: ${'a'.repeat(32)} steam: ${steamId} | Name: P${i} | Team ID: 1 | Squad ID: 1 | Is Leader: False | Role: Rifleman`,
              );
            }
            lines.push('----- Recently Disconnected Players [Max of 15] -----');
            writePacket(packet.id, lines.join('\n'));
            continue;
          }
          if (packet.body === 'ListSquads') {
            writePacket(packet.id, '');
            continue;
          }
          if (packet.body === 'ShowServerInfo') {
            writePacket(
              packet.id,
              JSON.stringify({
                MapName_s: state.mapName,
                GameMode_s: 'RAAS',
                ServerTickRate: 49.7,
              }),
            );
            continue;
          }
          if (packet.body === 'ShowNextMap') {
            writePacket(packet.id, 'Next level is X, layer is X');
            continue;
          }
          writePacket(packet.id, '');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

/**
 * Fake db supporting the full drizzle chains touched by a real (non-empty)
 * `ListPlayers` poll: `upsertPlayers`/`accruePlayerKitTime` (persist.ts)
 * additionally `select`/`insert`/`update` the `players`/`playerNameHistory`/
 * `auditLog` tables every poll. `select(...).where(...).limit(1)` always
 * resolves to `[]` (no matching row), which is sufficient here since these
 * tests only care about the seeding-specific `events` insert — every other
 * table's insert/update is a no-op success.
 */
function makeSeedingDb(insertedEvents: Array<Record<string, unknown>>) {
  const resolvedChain = () => {
    const chain = Promise.resolve(undefined) as Promise<undefined> & Record<string, unknown>;
    chain.onConflictDoNothing = vi.fn(() => Promise.resolve(undefined));
    chain.onConflictDoUpdate = vi.fn(() => Promise.resolve(undefined));
    chain.returning = vi.fn(() => Promise.resolve([]));
    return chain;
  };

  // Every poll also opens one transaction per upserted player; only the
  // session-reconcile transaction runs `execute`, so that is what is counted.
  const sessionExecute = vi.fn(async () => [{ changed_count: 0 }]);
  const db = {
    sessionExecute,
    transaction: vi.fn(async (callback: (tx: unknown) => unknown) =>
      callback({ ...db, execute: sessionExecute }),
    ),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => Object.assign(Promise.resolve([]), { limit: vi.fn(async () => []) })),
      })),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((v: Record<string, unknown>) => {
        if (table === events) insertedEvents.push(v);
        return resolvedChain();
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => Promise.resolve(undefined)),
      })),
    })),
  };
  return db as never;
}

describe('RconSupervisor seeding transitions', () => {
  it('crossing the seed threshold emits exactly one started envelope + events insert + live-bus publish; a repeat poll at the same count emits no further transition but refreshes the state key; a progress-only change still publishes', async () => {
    const state = { playerCount: 80, mapName: 'Gorodok_RAAS_v1' };
    const { server, port } = await makeSeedingRconServer(state);
    const redis = makeRedis() as unknown as {
      set: ReturnType<typeof vi.fn>;
      publish: ReturnType<typeof vi.fn>;
      xadd: ReturnType<typeof vi.fn>;
    };
    const insertedEvents: Array<Record<string, unknown>> = [];
    const db = makeSeedingDb(insertedEvents);
    const supervisor = new RconSupervisor({
      db,
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 30,
    });
    const liveTarget: Target = {
      ...target,
      serverId: 'srv-seeding',
      port,
      queryPort: port + 1000,
      seedLiveAt: 60,
      seedHysteresis: 5,
    };

    const stateKey = 'seeding:state:srv-seeding';
    const seedingEnvelopeTypes = () =>
      redis.xadd.mock.calls
        .map((call) => JSON.parse(call[call.length - 1] as string).type as string)
        .filter((t) => t.startsWith('server.seeding'));

    try {
      await supervisor.reconcile([liveTarget]);

      // First poll establishes the initial state at 80 players (>= liveAt):
      // 'live', no transition, no events insert.
      const deadline1 = Date.now() + 3000;
      while (Date.now() < deadline1 && !redis.set.mock.calls.some((c) => c[0] === stateKey)) {
        await sleep(15);
      }
      expect(insertedEvents).toHaveLength(0);

      // Cross the threshold: 80 -> 40 (< liveAt - hysteresis = 55).
      state.playerCount = 40;
      const deadline2 = Date.now() + 3000;
      while (Date.now() < deadline2 && insertedEvents.length === 0) {
        await sleep(15);
      }
      expect(insertedEvents).toHaveLength(1);
      expect(insertedEvents[0]).toMatchObject({
        kind: 'server.seeding_started',
        serverId: 'srv-seeding',
      });
      expect(
        (db as { sessionExecute: ReturnType<typeof vi.fn> }).sessionExecute,
      ).toHaveBeenCalledTimes(1);
      expect(seedingEnvelopeTypes()).toEqual(['server.seeding_started']);

      // Repeat polls at the same count: no further transition, but the
      // redis state key keeps refreshing every poll.
      const setCallsBeforeRepeat = redis.set.mock.calls.filter((c) => c[0] === stateKey).length;
      const deadlineRepeat = Date.now() + 3000;
      const stateRefreshCount = () => redis.set.mock.calls.filter((c) => c[0] === stateKey).length;
      while (Date.now() < deadlineRepeat && stateRefreshCount() <= setCallsBeforeRepeat) {
        await sleep(15);
      }
      expect(stateRefreshCount()).toBeGreaterThan(setCallsBeforeRepeat);
      expect(insertedEvents).toHaveLength(1);

      // Progress-only change (still seeding, no transition) still
      // publishes a live-bus 'server.seeding' update.
      const publishCallsBefore = redis.publish.mock.calls.length;
      state.playerCount = 45;
      const deadline3 = Date.now() + 3000;
      const sawUpdatedProgress = () =>
        redis.publish.mock.calls.some((call) => {
          try {
            const parsed = JSON.parse(call[1] as string) as {
              type: string;
              data: { current_players: number };
            };
            return parsed.type === 'server.seeding' && parsed.data.current_players === 45;
          } catch {
            return false;
          }
        });
      while (Date.now() < deadline3 && !sawUpdatedProgress()) {
        await sleep(15);
      }
      expect(sawUpdatedProgress()).toBe(true);
      expect(redis.publish.mock.calls.length).toBeGreaterThan(publishCallsBefore);
      expect(insertedEvents).toHaveLength(1);
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 10_000);

  it('a seed layer at high player count still emits seeding_started (acceptance criterion 2)', async () => {
    const state = { playerCount: 100, mapName: 'Sumari_Seed_v1' };
    const { server, port } = await makeSeedingRconServer(state);
    const redis = makeRedis() as unknown as { xadd: ReturnType<typeof vi.fn> };
    const insertedEvents: Array<Record<string, unknown>> = [];
    const db = makeSeedingDb(insertedEvents);
    const supervisor = new RconSupervisor({
      db,
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 30,
    });
    const liveTarget: Target = {
      ...target,
      serverId: 'srv-seed-layer',
      port,
      queryPort: port + 1000,
      seedLiveAt: 60,
      seedHysteresis: 5,
    };

    try {
      await supervisor.reconcile([liveTarget]);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && insertedEvents.length === 0) {
        await sleep(15);
      }
      expect(insertedEvents).toHaveLength(1);
      expect(insertedEvents[0]).toMatchObject({ kind: 'server.seeding_started' });
      const payload = insertedEvents[0]?.payload as { player_count: number; layer: string | null };
      expect(payload.player_count).toBe(100);
      expect(payload.layer).toBe('Sumari_Seed_v1');
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 5000);

  describe('join_link host (#980)', () => {
    function makeDbWithServerContext(insertedEvents: Array<Record<string, unknown>>) {
      const db = makeSeedingDb(insertedEvents) as Record<string, unknown>;
      return {
        ...db,
        query: {
          servers: { findFirst: vi.fn(async () => ({ displayName: 'Seed Server' })) },
          serverSettings: { findFirst: vi.fn(async () => ({ gamePort: 7787 })) },
        },
      } as never;
    }

    async function runSeedingStarted(): Promise<Array<Record<string, unknown>>> {
      const state = { playerCount: 80, mapName: 'Gorodok_RAAS_v1' };
      const { server, port } = await makeSeedingRconServer(state);
      const redis = makeRedis() as unknown as { xadd: ReturnType<typeof vi.fn> };
      const insertedEvents: Array<Record<string, unknown>> = [];
      const supervisor = new RconSupervisor({
        db: makeDbWithServerContext(insertedEvents),
        redis: redis as never,
        log: makeLogger(),
        pollIntervalMs: 30,
      });
      const liveTarget: Target = {
        ...target,
        serverId: 'srv-seed-join-link',
        port,
        queryPort: port + 1000,
        seedLiveAt: 60,
        seedHysteresis: 5,
      };
      try {
        await supervisor.reconcile([liveTarget]);
        state.playerCount = 40; // cross the threshold to trigger seeding_started
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && insertedEvents.length === 0) {
          await sleep(15);
        }
        return insertedEvents;
      } finally {
        await supervisor.stop();
        await closeServer(server);
      }
    }

    it('omits join_link when no public host is configured, instead of the RCON dial address', async () => {
      const previous = process.env.PANEL_PUBLIC_URL;
      delete process.env.PANEL_PUBLIC_URL;
      try {
        const events = await runSeedingStarted();
        expect(events).toHaveLength(1);
        const payload = events[0]?.payload as Record<string, unknown>;
        expect(payload).not.toHaveProperty('join_link');
      } finally {
        if (previous === undefined) delete process.env.PANEL_PUBLIC_URL;
        else process.env.PANEL_PUBLIC_URL = previous;
      }
    }, 5000);

    it('builds join_link from the panel public host, never the loopback RCON dial target', async () => {
      const previous = process.env.PANEL_PUBLIC_URL;
      process.env.PANEL_PUBLIC_URL = 'https://panel.example.com';
      try {
        const events = await runSeedingStarted();
        expect(events).toHaveLength(1);
        const payload = events[0]?.payload as { join_link?: string };
        expect(payload.join_link).toBe('steam://connect/panel.example.com:7787');
        expect(payload.join_link).not.toContain('127.0.0.1');
      } finally {
        if (previous === undefined) delete process.env.PANEL_PUBLIC_URL;
        else process.env.PANEL_PUBLIC_URL = previous;
      }
    }, 5000);
  });
});

describe('RconSupervisor command queue', () => {
  it('executes queued operator commands over the connected worker RCON session', async () => {
    const { server, port, commands } = await makePollingRconServer();
    const redis = makeRedis() as unknown as {
      set: ReturnType<typeof vi.fn>;
      publish: ReturnType<typeof vi.fn>;
      xadd: ReturnType<typeof vi.fn>;
      xgroup: ReturnType<typeof vi.fn>;
      xreadgroup: ReturnType<typeof vi.fn>;
      xautoclaim: ReturnType<typeof vi.fn>;
      get: ReturnType<typeof vi.fn>;
      xack: ReturnType<typeof vi.fn>;
    };
    redis.xreadgroup
      .mockResolvedValueOnce([
        [
          'rcon:commands:srv-command',
          [
            [
              '1700-0',
              [
                'request',
                JSON.stringify({
                  request_id: 'req-command',
                  command: 'AdminBroadcast',
                  args: ['Queue smoke'],
                  // Wall-clock: the queue drops commands older than its staleness window.
                  enqueued_at: new Date().toISOString(),
                }),
              ],
            ],
          ],
        ],
      ])
      .mockResolvedValue(null);
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 10_000,
    });
    const liveTarget: Target = {
      ...target,
      serverId: 'srv-command',
      port,
      queryPort: port + 1000,
    };

    try {
      await supervisor.reconcile([liveTarget]);

      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !commands.includes('AdminBroadcast Queue smoke')) {
        await sleep(25);
      }

      expect(commands).toContain('AdminBroadcast Queue smoke');
      expect(redis.xgroup).toHaveBeenCalledWith(
        'CREATE',
        'rcon:commands:srv-command',
        'worker-rcon:commands:v1',
        '0',
        'MKSTREAM',
      );
      expect(redis.set).toHaveBeenCalledWith(
        'rcon:command-result:req-command',
        expect.stringContaining('"ok":true'),
        'EX',
        120,
      );
      expect(redis.xack).toHaveBeenCalledWith(
        'rcon:commands:srv-command',
        'worker-rcon:commands:v1',
        '1700-0',
      );
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 5000);
});

describe('RconSupervisor redial on changed connection parameters', () => {
  function makeAuthCountingServer(): Promise<{
    server: Server;
    port: number;
    auths: () => number;
  }> {
    let auths = 0;
    return new Promise((resolve) => {
      const server = createServer((socket: Socket) => {
        const stream = new RconPacketStream();
        socket.on('data', (chunk: Buffer) => {
          for (const packet of stream.push(chunk)) {
            if (packet.type === SERVERDATA_AUTH) {
              auths++;
              socket.write(
                encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }),
              );
              socket.write(
                encodePacket({ id: packet.id, type: SERVERDATA_AUTH_RESPONSE, body: '' }),
              );
            } else if (packet.type === SERVERDATA_EXECCOMMAND) {
              socket.write(
                encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }),
              );
            }
          }
        });
      });
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        resolve({ server, port: addr.port, auths: () => auths });
      });
    });
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate() && Date.now() < deadline) await sleep(20);
    expect(predicate()).toBe(true);
  }

  it('replaces the per-server supervisor when host/port/password change, and only then', async () => {
    // An operator edited an external server's RCON endpoint through
    // PUT /external-connection; the next reconcile must dial the new one
    // instead of keeping the old socket alive until the worker restarts.
    const first = await makeAuthCountingServer();
    const second = await makeAuthCountingServer();
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: makeRedis(),
      log: makeLogger(),
      diag: diag as never,
      pollIntervalMs: 10_000,
    });
    const base: Target = { ...target, serverId: 'srv-redial', port: first.port };
    try {
      await supervisor.reconcile([base]);
      await waitFor(() => first.auths() >= 1);

      // A tickrate/seed-threshold tweak is not a redial.
      await supervisor.reconcile([{ ...base, tickrate: 60, seedLiveAt: 40 }]);
      expect(supervisor.size()).toBe(1);
      expect(second.auths()).toBe(0);
      expect(
        diag.emit.mock.calls.some(
          (call) => (call[0] as { payload?: { redialed?: string[] } }).payload?.redialed?.length,
        ),
      ).toBe(false);

      await supervisor.reconcile([{ ...base, port: second.port, password: 'rotated' }]);
      await waitFor(() => second.auths() >= 1);
      expect(supervisor.size()).toBe(1);
      const redial = diag.emit.mock.calls
        .map(
          (call) => call[0] as { kind: string; payload: { redialed?: string[]; added?: string[] } },
        )
        .find((ev) => ev.kind === 'rcon.targets.changed' && ev.payload.redialed?.length);
      expect(redial?.payload).toMatchObject({ redialed: ['srv-redial'], added: [], total: 1 });
    } finally {
      await supervisor.stop();
      await closeServer(first.server);
      await closeServer(second.server);
    }
  });
});

describe('RconSupervisor stop() (#982, #983)', () => {
  it('resolves promptly after a connected session instead of waiting on the old 1s polling interval', async () => {
    const { server, port } = await makePollingRconServer();
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: makeRedis(),
      log: makeLogger(),
      pollIntervalMs: 60_000,
    });
    const liveTarget: Target = {
      ...target,
      serverId: 'srv-stop-connected',
      port,
      queryPort: port + 1000,
    };

    try {
      await supervisor.reconcile([liveTarget]);
      // Give the connection a moment to actually establish before stopping.
      await sleep(200);

      const start = Date.now();
      await supervisor.stop();
      const elapsed = Date.now() - start;

      // The old code raced a real disconnect against a `setInterval(check, 1000)`
      // poll of `this.stopped`, so a stop right after connecting could take
      // most of a second. `stop()` now resolves its own signal directly.
      expect(elapsed).toBeLessThan(500);
    } finally {
      await closeServer(server);
    }
  }, 5000);

  it('resolves promptly even while a reconnect backoff is in progress, instead of waiting out the full backoff', async () => {
    // No server listens on this port: the supervisor's first connect attempt
    // fails and it settles into a (long) reconnect backoff.
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: makeRedis(),
      log: makeLogger(),
      initialBackoffMs: 60_000,
      maxBackoffMs: 60_000,
    });
    const deadTarget: Target = {
      ...target,
      serverId: 'srv-stop-backoff',
      port: 1, // nothing listens on port 1
    };

    await supervisor.reconcile([deadTarget]);
    // Let the failed connect attempt run its course into the backoff sleep.
    await sleep(200);

    const start = Date.now();
    await supervisor.stop();
    const elapsed = Date.now() - start;

    // Without the fix this hangs for the full 60s backoff (and the test's
    // own timeout below would fail first).
    expect(elapsed).toBeLessThan(2000);
  }, 5000);
});

describe('RconSupervisor persistence failures do not tear down a healthy RCON session (#981)', () => {
  it('keeps polling and stays connected across repeated database write failures', async () => {
    const state = { playerCount: 1, mapName: 'Gorodok_RAAS_v1' };
    const { server, port } = await makeSeedingRconServer(state);
    const redis = makeRedis() as unknown as { set: ReturnType<typeof vi.fn> };
    // Every persistence call throws — simulates Postgres being down or slow.
    const throwingDb = {
      select: () => {
        throw new Error('connection terminated unexpectedly');
      },
      insert: () => {
        throw new Error('connection terminated unexpectedly');
      },
      transaction: () => {
        throw new Error('connection terminated unexpectedly');
      },
    } as never;
    const supervisor = new RconSupervisor({
      db: throwingDb,
      redis: redis as never,
      log: makeLogger(),
      pollIntervalMs: 30,
    });
    const liveTarget: Target = {
      ...target,
      serverId: 'srv-db-down',
      port,
      queryPort: port + 1000,
    };

    try {
      await supervisor.reconcile([liveTarget]);

      // Give it several poll cycles — three consecutive RCON-exec failures
      // is what used to tear down a *healthy* client; DB failures must not
      // count toward that at all.
      const statusKey = 'rcon:status:srv-db-down';
      const deadline = Date.now() + 2000;
      let sawConnected = false;
      let sawPollFailed = false;
      while (Date.now() < deadline) {
        await sleep(20);
        for (const call of redis.set.mock.calls) {
          const [key, value] = call;
          if (key !== statusKey || typeof value !== 'string') continue;
          const parsed = JSON.parse(value) as { state?: string; reason?: string };
          if (parsed.state === 'connected') sawConnected = true;
          // schedulePoll's own failure path — reserved for an actual RCON
          // exec failure, and the one that tears the client down after
          // three strikes.
          if (parsed.reason === 'poll-failed') sawPollFailed = true;
        }
      }

      expect(sawConnected).toBe(true);
      // The DB-error path must never be classified as a poll (RCON) failure.
      expect(sawPollFailed).toBe(false);
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 5000);
});

describe('RconSupervisor overlapping reconciles', () => {
  it('leaves exactly one live connection when two reconciles replace the same target', async () => {
    const { server, port } = await makePollingRconServer();
    const sockets = new Set<Socket>();
    server.on('connection', (sock: Socket) => {
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
    });
    const supervisor = new RconSupervisor({ db: makeDb(), redis: makeRedis(), log: makeLogger() });
    const original = { ...target, port, password: 'one' };

    try {
      await supervisor.reconcile([original]);
      await sleep(200);
      const rotated = { ...original, password: 'two' };
      await Promise.all([supervisor.reconcile([rotated]), supervisor.reconcile([rotated])]);
      await sleep(300);
      expect(sockets.size).toBe(1);
    } finally {
      await supervisor.stop();
      for (const sock of sockets) sock.destroy();
      await closeServer(server);
    }
  });
});

describe('RconSupervisor deferred full poll', () => {
  it('runs a full poll that came due during a roster refresh as soon as the refresh ends', async () => {
    let releaseListPlayers: (raw: string) => void = () => undefined;
    const exec = vi.fn((command: string) =>
      command === 'ListPlayers'
        ? new Promise<string>((resolve) => {
            releaseListPlayers = resolve;
          })
        : Promise.resolve(''),
    );
    const log = makeLogger() as unknown as { warn: ReturnType<typeof vi.fn> };
    const supervisor = new RconSupervisor({
      db: makeDb(),
      redis: makeRedis(),
      log: log as never,
      initialBackoffMs: 600_000,
    });
    // Nothing listens on the target port: the connect loop fails once and then
    // parks for the backoff, leaving the injected client below untouched.
    await supervisor.reconcile([{ ...target, serverId: 'srv-deferred', port: 1 }]);
    await vi.waitFor(
      () => expect(log.warn).toHaveBeenCalledWith(expect.anything(), 'reconnect in 600000ms'),
      {
        timeout: 5000,
      },
    );
    await sleep(100);
    const perServer = (
      supervisor as unknown as { supervisors: Map<string, Record<string, unknown>> }
    ).supervisors.get('srv-deferred') as {
      client: unknown;
      refreshRoster(): Promise<void>;
      runFullPoll(): Promise<void>;
      fullPollPending: boolean;
    };
    perServer.client = { exec, close: vi.fn().mockResolvedValue(undefined) };

    try {
      const roster = perServer.refreshRoster();
      await perServer.runFullPoll();

      expect(perServer.fullPollPending).toBe(true);
      expect(exec).toHaveBeenCalledTimes(1);

      releaseListPlayers('');
      await roster;
      await sleep(50);

      // The full poll begins with its own ListPlayers, which the fake keeps pending.
      expect(exec.mock.calls.filter(([command]) => command === 'ListPlayers')).toHaveLength(2);
      expect(perServer.fullPollPending).toBe(false);
      releaseListPlayers('');
    } finally {
      perServer.client = undefined;
      await supervisor.stop();
    }
  });
});
