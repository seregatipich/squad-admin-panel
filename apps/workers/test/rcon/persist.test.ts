import { describe, expect, it, vi } from 'vitest';
import type { RconPlayer } from '../../src/rcon/parse-list-players.js';
import { PLAYER_LAST_SEEN_REFRESH_MS, upsertPlayers } from '../../src/rcon/persist.js';

function makePlayer(overrides?: Partial<RconPlayer>): RconPlayer {
  return {
    rcon_id: 1,
    eos_id: 'abcdef0123456789abcdef0123456789',
    steam_id64: '76561198000000001',
    name: 'TestPlayer',
    team_id: 1,
    squad_id: 2,
    is_leader: false,
    role: 'USA_Rifleman_01',
    ...overrides,
  };
}

function makeDb(
  existingPlayers: Array<{
    id: string;
    steamId64: bigint | null;
    canonicalName: string;
    eosId: string | null;
    lastSeenAt?: Date;
  }> = [],
) {
  const insertedValues: Array<{ table: string; values: Record<string, unknown> }> = [];
  const updatedValues: Array<{ table: string; set: Record<string, unknown> }> = [];

  const selectChain = {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockImplementation(() =>
        Promise.resolve(
          existingPlayers.map((row) => ({
            steamEosConflict: false,
            lastSeenAt: new Date(),
            ...row,
          })),
        ),
      ),
    }),
  };

  const updateChain = {
    set: vi.fn().mockReturnValue({
      where: vi.fn().mockImplementation((_args: unknown) => {
        updatedValues.push({
          table: 'players',
          set: updateChain.set.mock.calls[updateChain.set.mock.calls.length - 1]?.[0],
        });
        return Promise.resolve(undefined);
      }),
    }),
  };

  const insertChain = {
    values: vi.fn().mockImplementation((vals: Record<string, unknown>) => {
      insertedValues.push({ table: 'unknown', values: vals });
      return Object.assign(Promise.resolve(undefined), {
        onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
        onConflictDoNothing: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([{ id: vals.id }]),
        }),
      });
    }),
  };

  const db = {
    select: vi.fn().mockReturnValue(selectChain),
    update: vi.fn().mockReturnValue(updateChain),
    insert: vi.fn().mockReturnValue(insertChain),
    execute: vi.fn().mockResolvedValue([]),
    transaction: vi.fn(),
    _insertedValues: insertedValues,
    _updatedValues: updatedValues,
  };
  db.transaction.mockImplementation((run: (tx: typeof db) => Promise<unknown>) => run(db));

  return db as never;
}

describe('upsertPlayers', () => {
  it('returns immediately without any DB call when input is empty', async () => {
    const db = makeDb();
    await upsertPlayers(db, []);
    expect((db as { select: ReturnType<typeof vi.fn> }).select).not.toHaveBeenCalled();
  });

  it('creates new player with UUIDv7 when not found', async () => {
    const db = makeDb([]);
    await upsertPlayers(db, [makePlayer()]);
    const insertMock = (db as { insert: ReturnType<typeof vi.fn> }).insert;
    expect(insertMock).toHaveBeenCalledTimes(3); // players + name_history + audit_log
  });

  it('updates existing player instead of inserting', async () => {
    const db = makeDb([
      {
        id: '00000000-0000-7000-8000-000000000001',
        steamId64: BigInt('76561198000000001'),
        canonicalName: 'OldName',
        eosId: 'abcdef0123456789abcdef0123456789',
      },
    ]);
    const ids = await upsertPlayers(db, [makePlayer()]);
    const { execute, insert } = db as unknown as {
      execute: ReturnType<typeof vi.fn>;
      insert: ReturnType<typeof vi.fn>;
    };
    // One batched UPDATE ... FROM VALUES for the changed name, one history upsert, no new player.
    expect(execute).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(ids.get('abcdef0123456789abcdef0123456789')).toBe(
      '00000000-0000-7000-8000-000000000001',
    );
  });

  it('leaves a known player with an unchanged name and a fresh last_seen_at alone', async () => {
    const db = makeDb([
      {
        id: '00000000-0000-7000-8000-000000000001',
        steamId64: BigInt('76561198000000001'),
        canonicalName: 'TestPlayer',
        eosId: 'abcdef0123456789abcdef0123456789',
        lastSeenAt: new Date('2026-10-11T10:00:00.000Z'),
      },
    ]);

    const ids = await upsertPlayers(
      db,
      [makePlayer()],
      undefined,
      new Date(Date.parse('2026-10-11T10:00:00.000Z') + PLAYER_LAST_SEEN_REFRESH_MS - 1),
    );

    const { execute, insert, transaction } = db as unknown as {
      execute: ReturnType<typeof vi.fn>;
      insert: ReturnType<typeof vi.fn>;
      transaction: ReturnType<typeof vi.fn>;
    };
    expect(execute).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(ids.get('abcdef0123456789abcdef0123456789')).toBe(
      '00000000-0000-7000-8000-000000000001',
    );
  });

  it('refreshes a known player with an unchanged name once last_seen_at is stale', async () => {
    const db = makeDb([
      {
        id: '00000000-0000-7000-8000-000000000001',
        steamId64: BigInt('76561198000000001'),
        canonicalName: 'TestPlayer',
        eosId: 'abcdef0123456789abcdef0123456789',
        lastSeenAt: new Date('2026-10-11T10:00:00.000Z'),
      },
    ]);

    await upsertPlayers(
      db,
      [makePlayer()],
      undefined,
      new Date(Date.parse('2026-10-11T10:00:00.000Z') + PLAYER_LAST_SEEN_REFRESH_MS),
    );

    const { execute, insert } = db as unknown as {
      execute: ReturnType<typeof vi.fn>;
      insert: ReturnType<typeof vi.fn>;
    };
    expect(execute).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('creates audit event for new player', async () => {
    const db = makeDb([]);
    await upsertPlayers(db, [makePlayer()]);
    const insertMock = (db as { insert: ReturnType<typeof vi.fn> }).insert;
    expect(insertMock).toHaveBeenCalledTimes(3);
  });

  it('handles multiple players', async () => {
    const db = makeDb([]);
    const players = [
      makePlayer({ steam_id64: '76561198000000001', name: 'Alpha' }),
      makePlayer({
        eos_id: 'fedcba9876543210fedcba9876543210',
        steam_id64: '76561198000000002',
        name: 'Beta',
      }),
    ];
    await upsertPlayers(db, players);
    const selectMock = (db as { select: ReturnType<typeof vi.fn> }).select;
    // One lookup for the whole roster, plus one per new player inside its own transaction.
    expect(selectMock).toHaveBeenCalledTimes(3);
  });

  it('creates an EOS-only player with a null steam_id64', async () => {
    const db = makeDb([]);
    await upsertPlayers(db, [makePlayer({ steam_id64: null, name: 'EpicOnly' })]);
    const inserted = (db as { _insertedValues: Array<{ values: Record<string, unknown> }> })
      ._insertedValues;
    const playerRow = inserted.find((row) => 'canonicalName' in row.values);
    expect(playerRow?.values.steamId64).toBeNull();
    expect(playerRow?.values.eosId).toBe('abcdef0123456789abcdef0123456789');
  });

  it('does not steam-link an EOS-only player onto an existing row', async () => {
    const db = makeDb([
      {
        id: '00000000-0000-7000-8000-000000000002',
        steamId64: null,
        canonicalName: 'OldName',
        eosId: 'abcdef0123456789abcdef0123456789',
      },
    ]);
    await upsertPlayers(db, [makePlayer({ steam_id64: null })]);
    const insertMock = (db as { insert: ReturnType<typeof vi.fn> }).insert;
    const auditInsert = (
      db as { _insertedValues: Array<{ values: Record<string, unknown> }> }
    )._insertedValues.find((row) => row.values.actionType === 'player.steam_linked');
    expect(auditInsert).toBeUndefined();
    expect(insertMock).toHaveBeenCalled();
  });

  it('reports a failing player and still upserts the rest of the poll', async () => {
    const db = makeDb([]);
    const transaction = (db as { transaction: ReturnType<typeof vi.fn> }).transaction;
    const passThrough = transaction.getMockImplementation();
    transaction.mockImplementationOnce(() => Promise.reject(new Error('unique violation')));
    transaction.mockImplementation(passThrough as never);
    const onPlayerError = vi.fn();

    await upsertPlayers(
      db,
      [
        makePlayer({ name: 'Broken' }),
        makePlayer({
          name: 'Healthy',
          eos_id: 'fedcba9876543210fedcba9876543210',
          steam_id64: null,
        }),
      ],
      onPlayerError,
    );

    expect(onPlayerError).toHaveBeenCalledTimes(1);
    expect(onPlayerError.mock.calls[0]?.[0].name).toBe('Broken');
    const inserted = (db as { _insertedValues: Array<{ values: Record<string, unknown> }> })
      ._insertedValues;
    expect(inserted.some((row) => row.values.canonicalName === 'Healthy')).toBe(true);
  });
});
