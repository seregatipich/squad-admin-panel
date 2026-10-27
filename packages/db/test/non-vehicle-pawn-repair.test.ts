import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  NON_VEHICLE_PAWN_DUMP_HEADER,
  repairNonVehiclePawns,
} from '../src/combat/non-vehicle-pawn-repair.js';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  type IsolatedPackageTestDatabase,
} from './helpers/isolated-database.js';

/**
 * Repair of #288: `combat_events.attacker_vehicle` and the payload of `events` held pawns that the
 * client export does not name as a vehicle (deployables, emplacements, unlisted classes).
 */

const DATABASE_URL = process.env.DATABASE_URL;
const DEPLOYABLE = 'SQDeployableChildActor_GEN_VARIABLE_BP_PP87Mortar_Baseplate_C_CAT';
const EMPLACEMENT = 'BP_EmplacedDshk_Tripod';
const HULL = 'BP_BTR80_RUS';
const UNPAIRED_TURRET = 'BP_Tigr_Kord_Turret';

let database: IsolatedPackageTestDatabase | undefined;
let sql: postgres.Sql;
let serverId: string;

interface Seeded {
  at: string;
  vehicle: string | null;
  /** Kind of the `events` row stored next to the combat row; `null` for none. */
  eventKind?: string | null;
}

/** Seeds a `death` combat row and, by default, the `events` row live ingest writes next to it. */
async function seed({ at, vehicle, eventKind = 'combat_death' }: Seeded): Promise<string> {
  const eventId = randomUUID();
  await sql`
    INSERT INTO combat_events (event_type, server_id, attacker_vehicle, weapon, occurred_at)
    VALUES ('death', ${serverId}, ${vehicle}, 'BP_PKM', ${at})`;
  if (eventKind) {
    await sql`
      INSERT INTO events (event_id, server_id, occurred_at, kind, payload)
      VALUES (${eventId}, ${serverId}, ${at}, ${eventKind},
              ${sql.json({ weapon: 'BP_PKM', attacker_vehicle: vehicle })})`;
  }
  return eventId;
}

async function combatVehicles(): Promise<Array<string | null>> {
  const rows = await sql<{ attacker_vehicle: string | null }[]>`
    SELECT attacker_vehicle FROM combat_events WHERE server_id = ${serverId} ORDER BY occurred_at`;
  return rows.map((row) => row.attacker_vehicle);
}

async function payloads(): Promise<Array<Record<string, unknown>>> {
  const rows = await sql<{ payload: Record<string, unknown> }[]>`
    SELECT payload FROM events WHERE server_id = ${serverId} ORDER BY occurred_at`;
  return rows.map((row) => row.payload);
}

const apply = (lines: string[] = []) =>
  repairNonVehiclePawns(sql, {
    apply: true,
    writeDump: async (csvLines) => {
      lines.push(...csvLines);
    },
  });

beforeAll(async () => {
  if (!DATABASE_URL) return;
  database = await createIsolatedPackageTestDatabase(DATABASE_URL, 'non_vehicle_pawns');
  // A session time zone away from UTC must not move the month bounds of the repair.
  sql = postgres(database.url, {
    max: 2,
    onnotice: () => undefined,
    connection: { TimeZone: 'America/Los_Angeles' },
  });
  serverId = randomUUID();
  await sql`INSERT INTO servers (id, display_name, slug) VALUES (${serverId}, 'Pawns', ${`pawns-${serverId}`})`;
});

beforeEach(async () => {
  if (!database) return;
  await sql`DELETE FROM combat_events WHERE server_id = ${serverId}`;
  await sql`DELETE FROM events WHERE server_id = ${serverId}`;
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await database?.drop();
});

describeIfDb('repairNonVehiclePawns (#288)', () => {
  it('plans the rows of pawns that are not vehicles in a dry run and writes nothing', async () => {
    await seed({ at: '2026-07-10T10:00:00Z', vehicle: DEPLOYABLE });
    await seed({ at: '2026-07-10T10:01:00Z', vehicle: EMPLACEMENT });
    await seed({ at: '2026-07-10T10:02:00Z', vehicle: HULL });
    await seed({ at: '2026-07-10T10:03:00Z', vehicle: UNPAIRED_TURRET });
    await seed({ at: '2026-07-10T10:04:00Z', vehicle: null });
    const before =
      await sql`SELECT xmin::text, ctid::text FROM combat_events WHERE server_id = ${serverId} ORDER BY id`;

    const report = await repairNonVehiclePawns(sql);

    expect(report).toEqual({
      applied: false,
      months: [{ month: '2026-07-01', pawnClasses: 2, combatEvents: 2, events: 2 }],
      rowsChanged: 2,
      eventsChanged: 2,
    });
    expect(await combatVehicles()).toEqual([DEPLOYABLE, EMPLACEMENT, HULL, UNPAIRED_TURRET, null]);
    expect(
      await sql`SELECT xmin::text, ctid::text FROM combat_events WHERE server_id = ${serverId} ORDER BY id`,
    ).toEqual(before);
  });

  it('clears the column, moves the value to attacker_pawn in the payload and keeps vehicles', async () => {
    await seed({ at: '2026-07-10T10:00:00Z', vehicle: DEPLOYABLE });
    await seed({
      at: '2026-07-10T10:01:00Z',
      vehicle: EMPLACEMENT,
      eventKind: 'vehicle_destroyed',
    });
    await seed({ at: '2026-07-10T10:02:00Z', vehicle: HULL });
    await seed({ at: '2026-07-10T10:03:00Z', vehicle: UNPAIRED_TURRET });

    const report = await apply();

    expect(report.applied).toBe(true);
    expect(report.rowsChanged).toBe(2);
    expect(report.eventsChanged).toBe(2);
    expect(await combatVehicles()).toEqual([null, null, HULL, UNPAIRED_TURRET]);
    expect(await payloads()).toEqual([
      { weapon: 'BP_PKM', attacker_vehicle: null, attacker_pawn: DEPLOYABLE },
      { weapon: 'BP_PKM', attacker_vehicle: null, attacker_pawn: EMPLACEMENT },
      { weapon: 'BP_PKM', attacker_vehicle: HULL },
      { weapon: 'BP_PKM', attacker_vehicle: UNPAIRED_TURRET },
    ]);
  });

  it('repairs a combat row whose events row is gone and an events row whose combat row is gone', async () => {
    await seed({ at: '2026-07-10T10:00:00Z', vehicle: DEPLOYABLE, eventKind: null });
    await sql`
      INSERT INTO events (event_id, server_id, occurred_at, kind, payload)
      VALUES (${randomUUID()}, ${serverId}, '2026-07-11T10:00:00Z', 'combat_damage',
              ${sql.json({ attacker_vehicle: EMPLACEMENT })})`;

    const report = await apply();

    expect(report.rowsChanged).toBe(1);
    expect(report.eventsChanged).toBe(1);
    expect(await combatVehicles()).toEqual([null]);
    expect(await payloads()).toEqual([{ attacker_vehicle: null, attacker_pawn: EMPLACEMENT }]);
  });

  it('leaves events of other kinds alone', async () => {
    await seed({ at: '2026-07-10T10:00:00Z', vehicle: DEPLOYABLE, eventKind: 'chat_message' });

    await apply();

    expect(await payloads()).toEqual([{ weapon: 'BP_PKM', attacker_vehicle: DEPLOYABLE }]);
  });

  it('changes nothing on a second run', async () => {
    await seed({ at: '2026-07-10T10:00:00Z', vehicle: DEPLOYABLE });
    await apply();

    const second = await apply();

    expect(second.rowsChanged).toBe(0);
    expect(second.eventsChanged).toBe(0);
    expect(await repairNonVehiclePawns(sql)).toMatchObject({ rowsChanged: 0, eventsChanged: 0 });
  });

  it('visits the months in range, with UTC bounds whatever the session time zone', async () => {
    await seed({ at: '2026-06-30T23:30:00Z', vehicle: DEPLOYABLE });
    await seed({ at: '2026-07-01T00:30:00Z', vehicle: DEPLOYABLE });
    await seed({ at: '2026-08-15T10:00:00Z', vehicle: HULL });

    const dry = await repairNonVehiclePawns(sql);
    expect(dry.months.map((month) => [month.month, month.combatEvents])).toEqual([
      ['2026-06-01', 1],
      ['2026-07-01', 1],
      ['2026-08-01', 0],
    ]);

    const july = await repairNonVehiclePawns(sql, { fromMonth: '2026-07', toMonth: '2026-07' });
    expect(july.months.map((month) => month.month)).toEqual(['2026-07-01']);
    expect(july.rowsChanged).toBe(1);
  });

  it('writes a dump that restores the old values', async () => {
    const june = await seed({ at: '2026-06-30T23:30:00Z', vehicle: DEPLOYABLE });
    await seed({ at: '2026-07-10T10:00:00Z', vehicle: EMPLACEMENT });
    await seed({ at: '2026-07-10T10:01:00Z', vehicle: HULL });
    const lines: string[] = [];

    await apply(lines);

    expect(lines).toHaveLength(4);
    expect(lines.filter((line) => line.startsWith('combat_events,'))).toHaveLength(2);
    expect(lines).toContain(`events,${june},2026-06-30T23:30:00.000000Z,${DEPLOYABLE}`);
    expect(NON_VEHICLE_PAWN_DUMP_HEADER).toBe('table,id,occurred_at,old_attacker_vehicle');

    await sql`CREATE TEMP TABLE pawns_before (tbl text, id text, occurred_at timestamptz, old_attacker_vehicle text)`;
    for (const line of lines) {
      const [tbl, id, occurredAt, oldValue] = line.split(',');
      await sql`INSERT INTO pawns_before VALUES (${tbl!}, ${id!}, ${occurredAt!}, ${oldValue!})`;
    }
    await sql`
      UPDATE combat_events c SET attacker_vehicle = b.old_attacker_vehicle
        FROM pawns_before b
       WHERE b.tbl = 'combat_events' AND c.id = b.id::bigint AND c.occurred_at = b.occurred_at
         AND c.attacker_vehicle IS NULL`;
    await sql`
      UPDATE events e
         SET payload = (e.payload - 'attacker_pawn')
                       || jsonb_build_object('attacker_vehicle', b.old_attacker_vehicle)
        FROM pawns_before b
       WHERE b.tbl = 'events' AND e.event_id = b.id::uuid AND e.occurred_at = b.occurred_at
         AND e.payload->>'attacker_pawn' = b.old_attacker_vehicle`;

    expect(await combatVehicles()).toEqual([DEPLOYABLE, EMPLACEMENT, HULL]);
    expect(await payloads()).toEqual([
      { weapon: 'BP_PKM', attacker_vehicle: DEPLOYABLE },
      { weapon: 'BP_PKM', attacker_vehicle: EMPLACEMENT },
      { weapon: 'BP_PKM', attacker_vehicle: HULL },
    ]);
  });

  it('rolls the month back when its dump cannot be written', async () => {
    await seed({ at: '2026-07-10T10:00:00Z', vehicle: DEPLOYABLE });

    await expect(
      repairNonVehiclePawns(sql, {
        apply: true,
        writeDump: async () => {
          throw new Error('disk full');
        },
      }),
    ).rejects.toThrow('disk full');

    expect(await combatVehicles()).toEqual([DEPLOYABLE]);
    expect(await payloads()).toEqual([{ weapon: 'BP_PKM', attacker_vehicle: DEPLOYABLE }]);
  });

  it('refuses to apply without a rollback record and rejects a malformed month', async () => {
    await expect(repairNonVehiclePawns(sql, { apply: true })).rejects.toThrow(/writeDump/);
    await expect(repairNonVehiclePawns(sql, { fromMonth: '2026-13' })).rejects.toThrow(/YYYY-MM/);
  });

  it('reports no month when nothing is stored', async () => {
    expect(await repairNonVehiclePawns(sql)).toEqual({
      applied: false,
      months: [],
      rowsChanged: 0,
      eventsChanged: 0,
    });
  });
});
