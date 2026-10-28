/**
 * Reconciliation of the game's admin-command log with the RCON command journal (#185), against a
 * real Postgres: `rcon.admin_command` events (what log-ingest parses from `LogSquad: ADMIN COMMAND:
 * ... from RCON`) against `sent` journal rows (what the panel's own client wrote). A mutating
 * command the game ran with no journal row near it did not come through the panel.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { events, servers } from '@squad/db/schema';
import { buildJournalRecord } from '@squad/shared-types';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { insertJournalRecord } from '../../src/rcon/journal-flush.js';
import {
  findUnjournaledCommands,
  JournalReconciler,
  parseAllowedSummaries,
  RECONCILE_LAG_MS,
} from '../../src/rcon/reconcile.js';

const DATABASE_URL = process.env.DATABASE_URL;

let sql: postgres.Sql;
let db: DatabaseClient;
let serverId: string;
let otherServerId: string;
const NOW = Date.now();
const WINDOW = { from: new Date(NOW - 10 * 60_000), to: new Date(NOW) };

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

beforeEach(async () => {
  if (!DATABASE_URL) return;
  serverId = randomUUID();
  otherServerId = randomUUID();
  await db.insert(servers).values([
    { id: serverId, displayName: 'Reconcile A', slug: `reconcile-${serverId}` },
    { id: otherServerId, displayName: 'Reconcile B', slug: `reconcile-${otherServerId}` },
  ]);
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

/** The database is shared with other suites: only this test's servers count. */
async function mine<T extends { serverId: string }>(found: Promise<T[]>): Promise<T[]> {
  return (await found).filter((f) => f.serverId === serverId || f.serverId === otherServerId);
}

function emittedForMine(diag: { emit: ReturnType<typeof vi.fn> }) {
  return diag.emit.mock.calls
    .map((call) => call[0] as { serverId: string })
    .filter((e) => e.serverId === serverId || e.serverId === otherServerId);
}

async function gameRan(summary: string, secondsAgo: number, id = serverId, source = 'RCON') {
  await db.insert(events).values({
    eventId: randomUUID(),
    serverId: id,
    occurredAt: new Date(NOW - secondsAgo * 1000),
    kind: 'rcon.admin_command',
    payload: { summary, source },
  });
}

async function panelSent(secondsAgo: number, id = serverId) {
  await insertJournalRecord(
    db,
    buildJournalRecord(
      id,
      {
        phase: 'sent',
        command: 'AdminKick 76561198000000001 spam',
        requestId: randomUUID(),
        source: 'api:test',
        actorPlayerId: null,
      },
      undefined,
      NOW - secondsAgo * 1000,
    ),
  );
}

describeIfDb('journal reconciliation (#185)', () => {
  it('finds nothing when every mutating command the game ran has a journal row beside it', async () => {
    await gameRan('Kicked player 3. [Online IDs= EOS: 0002 steam: 76561198000000001]', 300);
    await panelSent(298);
    await gameRan('Message broadcasted <hello>', 120);
    await panelSent(125);

    expect(await mine(findUnjournaledCommands(db, WINDOW))).toEqual([]);
  });

  it('reports a command the game ran that the panel never sent, with its verb and no ids', async () => {
    await gameRan('Kicked player 3. [Online IDs= EOS: 0002 steam: 76561198000000001]', 300);

    const findings = await mine(findUnjournaledCommands(db, WINDOW));

    expect(findings).toEqual([
      {
        serverId,
        count: 1,
        verbs: ['Kicked'],
        firstAt: new Date(NOW - 300_000),
        lastAt: new Date(NOW - 300_000),
      },
    ]);
    expect(JSON.stringify(findings)).not.toContain('76561198000000001');
  });

  it('lets one journal row account for one game-side command only', async () => {
    await gameRan('Kicked player 3.', 200);
    await gameRan('Kicked player 4.', 199);
    await panelSent(200);

    const [finding] = await mine(findUnjournaledCommands(db, WINDOW));

    expect(finding).toMatchObject({ serverId, count: 1 });
  });

  it('does not match a journal row of another server or one far from the command', async () => {
    await gameRan('Kicked player 3.', 200);
    await panelSent(200, otherServerId);
    await panelSent(100);

    const findings = await mine(findUnjournaledCommands(db, WINDOW));

    expect(findings.map((f) => [f.serverId, f.count])).toEqual([[serverId, 1]]);
  });

  it('ignores read-only commands another client polls with, and commands that did not come from RCON', async () => {
    await gameRan('ListPlayers', 200);
    await gameRan('ShowServerInfo', 190);
    await gameRan('Kicked player 9.', 180, serverId, 'Steam:76561198000000009');

    expect(await mine(findUnjournaledCommands(db, WINDOW))).toEqual([]);
  });

  it('skips the commands of an allowlisted second client and still reports an unknown one', async () => {
    await gameRan('Remote admin has warned player Someone for AFK', 200);
    await gameRan('Banned player 7.', 150);
    const allowed = parseAllowedSummaries('^Remote admin has warned');

    const findings = await mine(findUnjournaledCommands(db, WINDOW, allowed));

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ count: 1, verbs: ['Banned'] });
    expect(await mine(findUnjournaledCommands(db, WINDOW))).toMatchObject([{ count: 2 }]);
  });

  it('ignores game-side commands outside the window', async () => {
    await gameRan('Kicked player 3.', 11 * 60);

    expect(await mine(findUnjournaledCommands(db, WINDOW))).toEqual([]);
  });

  it('raises one rcon.unjournaled_command diagnostic per server and does not repeat it on the next pass', async () => {
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    let clock = NOW;
    const reconciler = new JournalReconciler({
      db,
      diag: diag as never,
      allowedSummaries: [],
      now: () => clock,
    });
    // The first pass starts at the worker's own start; the command comes after it.
    await gameRan('Kicked player 3.', 5, serverId);
    await gameRan('Kicked player 4.', 4, serverId);
    await gameRan('Banned player 9.', 3, otherServerId);

    expect(await mine(reconciler.run())).toEqual([]);

    clock = NOW + RECONCILE_LAG_MS + 60_000;
    const findings = await mine(reconciler.run());

    expect(findings.map((f) => [f.serverId, f.count]).sort()).toEqual(
      [
        [serverId, 2],
        [otherServerId, 1],
      ].sort(),
    );
    expect(emittedForMine(diag)).toHaveLength(2);
    expect(diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        component: 'worker-rcon',
        kind: 'rcon.unjournaled_command',
        severity: 'warn',
        serverId,
        payload: expect.objectContaining({ count: 2, verbs: ['Kicked', 'Kicked'] }),
      }),
    );

    expect(await mine(reconciler.run())).toEqual([]);
    expect(emittedForMine(diag)).toHaveLength(2);
  });

  it('leaves the window where it was when a pass fails, so the next pass covers it', async () => {
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    let clock = NOW;
    const reconciler = new JournalReconciler({
      db,
      diag: diag as never,
      allowedSummaries: [],
      now: () => clock,
    });
    await gameRan('Kicked player 3.', 2);
    clock = NOW + RECONCILE_LAG_MS + 60_000;
    diag.emit.mockRejectedValueOnce(new Error('diag down'));

    await expect(reconciler.run()).rejects.toThrow('diag down');
    const retry = await mine(reconciler.run());

    expect(retry.map((f) => f.serverId)).toEqual([serverId]);
  });
});

it('parses the allowlist of known second clients', () => {
  expect(parseAllowedSummaries(undefined)).toEqual([]);
  expect(parseAllowedSummaries(' ^Remote admin , ,Broadcast')).toEqual([
    /^Remote admin/i,
    /Broadcast/i,
  ]);
  expect(() => parseAllowedSummaries('(')).toThrow();
});
