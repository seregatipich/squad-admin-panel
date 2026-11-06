import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  combatEvents,
  createDatabaseClient,
  events,
  players,
  serverSettings,
  servers,
} from '@squad/db';
import { runWorker, startWorker, type WorkerSpec } from '@squad/worker-kit';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';

/**
 * Starts the real log-ingest worker against real Postgres and Redis with a fake host bridge, and
 * restarts it to check that a resumed container tail rebuilds the parser's context from the lines
 * before the cursor (finding A-WRK-3): a connect whose `PostLogin` came before the restart keeps
 * its IP, a kill from a vehicle seat taken before the restart names the vehicle, and the context
 * lines themselves cause no side effect.
 */
const harness = vi.hoisted(() => ({
  follows: [] as Array<{
    name: string;
    params: { name: string; tail?: number; since?: string };
    send: (text: string) => void;
  }>,
  diagEmit: vi.fn().mockResolvedValue(undefined),
  persistCalls: vi.fn(),
  publishCalls: vi.fn(),
  combatFlushes: vi.fn(),
  matchCommands: vi.fn(),
  chatCalls: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));

vi.mock('@squad/bridge-client', () => ({
  BridgeClient: vi.fn(function BridgeClient() {
    let release: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      close: vi.fn(async () => release()),
      containerInspect: vi.fn(async () => ({ id: 'id-1', started_at: 'start-1' })),
      squadLogRetentionSweep: vi.fn().mockResolvedValue({
        retention_days: 10,
        cutoff: '2026-06-27T12:00:00Z',
        servers_scanned: 0,
        log_dirs_scanned: 0,
        files_scanned: 0,
        deleted_count: 0,
        deleted_bytes: 0,
        error_count: 0,
        errors: [],
      }),
      containerLogsFollow: vi.fn(
        async (
          params: { name: string; tail?: number; since?: string },
          onFrame: (frame: { stream: string; data: string }) => void,
        ) => {
          harness.follows.push({
            name: params.name,
            params,
            send: (text) => onFrame({ stream: 'stdout', data: text }),
          });
          await closed;
        },
      ),
    };
  }),
}));
vi.mock('../../src/log-ingest/geoip/provider.js', () => ({
  GeoIpProvider: vi.fn(function GeoIpProvider() {
    return {
      refreshIfDue: vi.fn().mockResolvedValue(false),
      getLookup: vi.fn().mockResolvedValue(null),
    };
  }),
}));
vi.mock('@squad/shared-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/shared-config')>()),
  startHeartbeat: vi.fn(() => vi.fn()),
}));
vi.mock('@squad/diag', () => ({
  createDiag: vi.fn(() => ({ emit: harness.diagEmit })),
}));
vi.mock('@squad/worker-kit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/worker-kit')>()),
  runWorker: vi.fn(),
}));
vi.mock('../../src/log-ingest/event-store.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/log-ingest/event-store.js')>();
  return {
    ...original,
    persistIsNewEvent: vi.fn((...args: Parameters<typeof original.persistIsNewEvent>) => {
      harness.persistCalls(args[1].type);
      return original.persistIsNewEvent(...args);
    }),
  };
});
vi.mock('../../src/log-ingest/publish.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/log-ingest/publish.js')>();
  return {
    publish: vi.fn((...args: Parameters<typeof original.publish>) => {
      harness.publishCalls(args[1].type);
      return original.publish(...args);
    }),
  };
});
vi.mock('../../src/log-ingest/combat/batcher.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/log-ingest/combat/batcher.js')>();
  return {
    ...original,
    flushCombatLines: vi.fn((...args: Parameters<typeof original.flushCombatLines>) => {
      harness.combatFlushes(args[0].length);
      return original.flushCombatLines(...args);
    }),
  };
});
vi.mock('../../src/log-ingest/match/store.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/log-ingest/match/store.js')>();
  return {
    ...original,
    handleMatchCommand: vi.fn((...args: Parameters<typeof original.handleMatchCommand>) => {
      harness.matchCommands(args[2].kind);
      return original.handleMatchCommand(...args);
    }),
  };
});
vi.mock('@squad/chat-ingest', async (importOriginal) => {
  const original = await importOriginal<typeof import('@squad/chat-ingest')>();
  return {
    ...original,
    handleChat: vi.fn((...args: Parameters<typeof original.handleChat>) => {
      harness.chatCalls();
      return original.handleChat(...args);
    }),
  };
});

/** Ids of this run only: the connect creates a player row, which other files' fixtures must not meet. */
const EOS = randomBytes(16).toString('hex');
const STEAM = `7656119${String(randomInt(1e9, 1e10))}`;
const IDS_OPEN = `(Online IDs: EOS: ${EOS} steam: ${STEAM}`;
const MAP =
  '/Game/Maps/Jensens_Range/Gameplay_Layers/Jensens_Range_WPMC-TLF.Jensens_Range_WPMC-TLF';

/** Real-shaped game lines (see `real-connect-lines` and `vehicle-seat-lines` regressions). */
const game = {
  postLogin: `[2026.10.29-10.00.01:100][206]LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/Kamdesh_Highlands/Gameplay_Layers/Kamdesh_Invasion_v1.Kamdesh_Invasion_v1:PersistentLevel.BP_PlayerController_C_2130426410 (IP: 203.0.113.9 | Online IDs: EOS: ${EOS} steam: ${STEAM})`,
  join: '[2026.10.29-10.00.01:300][206]LogNet: Join succeeded: ShyGuy',
  enterVehicle: `[2026.10.29-10.00.02:883][252]LogSquadTrace: [DedicatedServer]OnPossess(): PC=ShyGuy ${IDS_OPEN}) Entered Vehicle Pawn=BP_UH60_TLF_PKM_C_2147386709 (Asset Name = BP_UH60_TLF_PKM_C) FullPath=BP_UH60_TLF_PKM_C ${MAP}:PersistentLevel.BP_UH60_TLF_PKM_C_2147386709 Seat Number=0`,
  kill: `[2026.10.29-10.00.30:000][400]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from BP_PlayerController_C_1 ${IDS_OPEN} | Contoller ID: BP_PlayerController_C_1) caused by BP_PKM_C_2147403106`,
  newGame:
    '[2026.10.29-10.00.00:000][0]LogWorld: Bringing World /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1 up for play (max tick rate 50) at 2026.10.29',
  matchStart:
    '[2026.10.29-10.00.00:500][110]LogGameState: Match State Changed from WaitingToStart to InProgress',
  chat: `[2026.10.29-10.00.03:485][123]LogSquad: ChatMessage: ${STEAM} [Online IDs: EOS: ${EOS} steam: ${STEAM}] ShyGuy : ChatAll : hello everyone`,
  fatal:
    '[2026.10.29-10.00.04:500][123]Fatal error: Array index out of bounds: 5 from an array of size 3',
  malformed: '[not a squad log line',
  disconnect: `[2026.10.29-10.01.00:087][233]LogNet: UChannel::Close: Sending CloseBunch. ChIndex == 0. Name: [UChannel] ChIndex: 0, Closing: 0 [UNetConnection] RemoteAddr: 203.0.113.9:60419, Name: EOSIpNetConnection_2130439491, Driver: GameNetDriver EOSNetDriver_2131536283, IsServer: YES, PC: BP_PlayerController_C_2130438728, Owner: BP_PlayerController_C_2130438728, UniqueId: RedpointEOS:${EOS.toUpperCase()}`,
};

/** Docker timestamp `n` seconds after 10:00 on the test day. */
const dockerTs = (n: number) => `2026-10-29T10:00:${String(n).padStart(2, '0')}.100000000Z`;
const framed = (ts: string, line: string) => `${ts} ${line}\n`;

describeIfDbAndRedis('log-ingest resume rebuilds parser context before the cursor', () => {
  const db = createDatabaseClient(process.env.DATABASE_URL as string);
  const serverIds: string[] = [];
  let spec: WorkerSpec;
  let stopSession: (() => Promise<void>) | undefined;

  async function createServer(): Promise<string> {
    const id = randomUUID();
    serverIds.push(id);
    await db
      .insert(servers)
      .values({ id, displayName: `resume ${id}`, slug: `resume-${id}`, status: 'running' });
    await db.insert(serverSettings).values({
      serverId: id,
      installPath: `/srv/${id}`,
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
    });
    return id;
  }

  async function startSession(): Promise<void> {
    const signals = new EventEmitter();
    const exit = vi.fn();
    await startWorker(
      { ...spec, log: harness.log as never },
      { signalTarget: signals as never, exit, env: { ...process.env } },
    );
    stopSession = async () => {
      signals.emit('SIGTERM', 'SIGTERM');
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 15_000 });
      stopSession = undefined;
    };
  }

  async function firstFollow(serverId: string) {
    const name = `squad-${serverId}`;
    await vi.waitFor(() => expect(harness.follows.some((f) => f.name === name)).toBe(true), {
      timeout: 10_000,
    });
    const follow = harness.follows.find((f) => f.name === name);
    if (!follow) throw new Error('follow missing');
    return follow;
  }

  /**
   * First session: hands `lines` over one second apart, waits for `settled`, and stops, which
   * stores the cursor at the last line (the fake bridge hands lines to the tail synchronously).
   */
  async function deliverAndStop(
    serverId: string,
    lines: string[],
    settled: () => Promise<void> = async () => undefined,
  ): Promise<void> {
    await startSession();
    const follow = await firstFollow(serverId);
    lines.forEach((line, i) => {
      follow.send(framed(dockerTs(i + 1), line));
    });
    await vi.waitFor(settled, { timeout: 20_000 });
    await stopSession?.();
    harness.follows.length = 0;
  }

  const storedEvents = (serverId: string) =>
    db.select().from(events).where(eq(events.serverId, serverId));
  const storedCombat = (serverId: string) =>
    db.select().from(combatEvents).where(eq(combatEvents.serverId, serverId));

  beforeAll(async () => {
    delete process.env.APP_ENCRYPTION_KEY;
    delete process.env.GEOIP_DB_PATH;
    await import('../../src/log-ingest/index.js');
    spec = vi.mocked(runWorker).mock.calls.at(-1)?.[0] as WorkerSpec;
  }, 30_000);

  beforeEach(() => {
    harness.follows.length = 0;
    for (const spy of [
      harness.diagEmit,
      harness.persistCalls,
      harness.publishCalls,
      harness.combatFlushes,
      harness.matchCommands,
      harness.chatCalls,
    ]) {
      spy.mockClear();
    }
  });

  afterAll(async () => {
    await stopSession?.();
    for (const id of serverIds) await db.delete(combatEvents).where(eq(combatEvents.serverId, id));
    for (const id of serverIds) await db.delete(events).where(eq(events.serverId, id));
    for (const id of serverIds) await db.delete(servers).where(eq(servers.id, id));
    await db.delete(players).where(eq(players.eosId, EOS));
    await db.$client.end();
  }, 30_000);

  it('pairs a Join succeeded after the restart with the PostLogin at the cursor', async () => {
    const serverId = await createServer();
    await deliverAndStop(serverId, [game.postLogin]);

    await startSession();
    const resumed = await firstFollow(serverId);
    resumed.send(framed(dockerTs(1), game.postLogin));
    resumed.send(framed(dockerTs(2), game.join));
    await vi.waitFor(async () => expect(await storedEvents(serverId)).toHaveLength(1), {
      timeout: 20_000,
    });
    await stopSession?.();

    expect(resumed.params).toEqual({
      name: `squad-${serverId}`,
      tail: 5000,
      since: '2026-10-29T09:50:01.100000000Z',
    });
    const stored = await storedEvents(serverId);
    expect(stored.map(({ kind, payload }) => ({ kind, payload }))).toEqual([
      {
        kind: 'player.connected',
        payload: expect.objectContaining({ name: 'ShyGuy', eos_id: EOS, ip: '203.0.113.9' }),
      },
    ]);
    expect(harness.persistCalls).toHaveBeenCalledTimes(1);
  }, 90_000);

  it('names the vehicle of a seat taken before the restart on a kill after it', async () => {
    const serverId = await createServer();
    await deliverAndStop(serverId, [game.enterVehicle]);

    await startSession();
    const resumed = await firstFollow(serverId);
    resumed.send(framed(dockerTs(1), game.enterVehicle));
    resumed.send(framed(dockerTs(2), game.kill));
    await vi.waitFor(
      async () =>
        expect(
          (await storedCombat(serverId)).filter((row) => row.eventType === 'death'),
        ).toHaveLength(1),
      { timeout: 20_000 },
    );
    await stopSession?.();

    const [kill] = (await storedCombat(serverId)).filter((row) => row.eventType === 'death');
    expect(kill?.attackerVehicle).toBe('BP_UH60_TLF_PKM');
    expect(harness.combatFlushes.mock.calls.reduce((total, [lines]) => total + lines, 0)).toBe(1);
  }, 90_000);

  it('causes no side effect for the context lines themselves', async () => {
    const serverId = await createServer();
    const lines = [
      game.newGame,
      game.matchStart,
      game.postLogin,
      game.join,
      game.enterVehicle,
      game.chat,
      game.kill,
      game.fatal,
      game.malformed,
    ];
    await deliverAndStop(serverId, lines, async () => {
      expect(harness.matchCommands).toHaveBeenCalled();
      expect(harness.chatCalls).toHaveBeenCalled();
      expect(harness.persistCalls).toHaveBeenCalledWith('player.connected');
      expect((await storedCombat(serverId)).length).toBeGreaterThan(0);
      const kinds = harness.diagEmit.mock.calls.map(([event]) => event.kind);
      expect(kinds).toEqual(expect.arrayContaining(['parser_error', 'squad.log.fatal']));
    });
    const before = {
      events: (await storedEvents(serverId)).length,
      combat: (await storedCombat(serverId)).length,
    };
    for (const spy of [
      harness.diagEmit,
      harness.persistCalls,
      harness.publishCalls,
      harness.combatFlushes,
      harness.matchCommands,
      harness.chatCalls,
    ]) {
      spy.mockClear();
    }

    await startSession();
    const resumed = await firstFollow(serverId);
    lines.forEach((line, i) => {
      resumed.send(framed(dockerTs(i + 1), line));
    });
    // A line after the cursor: once its event is stored, every context line before it was read.
    resumed.send(framed(dockerTs(lines.length + 1), game.disconnect));
    await vi.waitFor(
      async () => expect(await storedEvents(serverId)).toHaveLength(before.events + 1),
      { timeout: 20_000 },
    );
    await stopSession?.();

    expect(harness.persistCalls.mock.calls).toEqual([['player.disconnected']]);
    expect(harness.publishCalls.mock.calls).toEqual([['player.disconnected']]);
    expect(harness.combatFlushes).not.toHaveBeenCalled();
    expect(harness.matchCommands).not.toHaveBeenCalled();
    expect(harness.chatCalls).not.toHaveBeenCalled();
    expect((await storedCombat(serverId)).length).toBe(before.combat);
    const parserDiag = harness.diagEmit.mock.calls
      .map(([event]) => event)
      .filter((event) => event.serverId === serverId && !event.kind.startsWith('tail.'));
    expect(parserDiag).toEqual([]);
  }, 90_000);
});
