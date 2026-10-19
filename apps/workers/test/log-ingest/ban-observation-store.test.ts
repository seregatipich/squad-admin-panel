import { createDatabaseClient, moderationActions, players, servers } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { handleBanObserved } from '../../src/log-ingest/ban-observation/store.js';

const db = createDatabaseClient(process.env.DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = '00000000-0000-7000-8000-000000000a01';
const OTHER_SERVER_ID = '00000000-0000-7000-8000-000000000a02';
const STEAM = '76561198166600101';
const EOS = '0a01aaaa0a01aaaa0a01aaaa0a01aaaa';
const NOW = Date.now();

function observedEvent(
  overrides: { at?: Date; payload?: Record<string, unknown> } = {},
): EventEnvelope {
  return {
    event_id: uuidv7(),
    version: 1,
    type: 'ban.observed',
    server_id: SERVER_ID,
    ts: (overrides.at ?? new Date(NOW)).toISOString(),
    actor: { kind: 'system', id: null },
    correlation_id: null,
    payload: {
      steam_id64: STEAM,
      eos_id: EOS,
      name: 'BanObservationTester',
      admin_label: 'N/A',
      source: 'RCON',
      interval: '4m',
      expires_at: null,
      ...overrides.payload,
    },
  };
}

let playerId: string;

async function panelBan(
  createdAt: Date,
  values: Partial<typeof moderationActions.$inferInsert> = {},
): Promise<string> {
  const [row] = await db
    .insert(moderationActions)
    .values({
      playerId,
      serverId: SERVER_ID,
      actionType: 'ban',
      authorSystemLabel: 'ban-observation-test',
      reason: 'test',
      context: { ban_length: '4m', target: EOS, source: 'player_card' },
      createdAt,
      ...values,
    })
    .returning({ id: moderationActions.id });
  if (!row) throw new Error('ledger insert returned no row');
  return row.id;
}

async function contextOf(id: string): Promise<Record<string, unknown>> {
  const [row] = await db
    .select({ context: moderationActions.context })
    .from(moderationActions)
    .where(eq(moderationActions.id, id));
  return row?.context as Record<string, unknown>;
}

async function ledgerRows() {
  return db.select().from(moderationActions).where(eq(moderationActions.playerId, playerId));
}

describeIfDb('handleBanObserved', () => {
  beforeAll(async () => {
    for (const [id, slug] of [
      [SERVER_ID, 'ban-observation-a'],
      [OTHER_SERVER_ID, 'ban-observation-b'],
    ] as const) {
      await db.insert(servers).values({ id, displayName: slug, slug });
    }
    const [player] = await db
      .insert(players)
      .values({
        steamId64: BigInt(STEAM),
        eosId: EOS,
        canonicalName: 'BanObservationTester',
        canonicalNameNormalized: 'banobservationtester',
      })
      .returning({ id: players.id });
    if (!player) throw new Error('player insert returned no row');
    playerId = player.id;
  });

  afterEach(async () => {
    await db.delete(moderationActions).where(eq(moderationActions.playerId, playerId));
  });

  afterAll(async () => {
    await db.delete(players).where(eq(players.steamId64, BigInt(STEAM)));
    await db.delete(servers).where(eq(servers.id, SERVER_ID));
    await db.delete(servers).where(eq(servers.id, OTHER_SERVER_ID));
    await db.$client.end();
  });

  it('links the log line to the ban the panel issued and keeps the rest of its context', async () => {
    const ledgerId = await panelBan(new Date(NOW + 400));
    const event = observedEvent();

    const result = await handleBanObserved(db, { serverId: SERVER_ID, event });

    expect(result).toEqual({ outcome: 'linked', moderationActionId: ledgerId });
    expect(await contextOf(ledgerId)).toEqual({
      ban_length: '4m',
      target: EOS,
      source: 'player_card',
      game_observed_event_id: event.event_id,
      game_observed_at: event.ts,
    });
  });

  it('never creates a ledger row from an observation', async () => {
    await panelBan(new Date(NOW));
    const noRetry = { retryDelaysMs: [] };
    await handleBanObserved(db, { serverId: SERVER_ID, event: observedEvent() }, noRetry);
    await handleBanObserved(db, { serverId: SERVER_ID, event: observedEvent() }, noRetry);

    expect(await ledgerRows()).toHaveLength(1);
  });

  it('leaves a ban no panel row explains as an observation only', async () => {
    const result = await handleBanObserved(
      db,
      { serverId: SERVER_ID, event: observedEvent() },
      { retryDelaysMs: [] },
    );

    expect(result).toEqual({ outcome: 'unmatched' });
    expect(await ledgerRows()).toHaveLength(0);
  });

  it('finds the ledger row when the panel records its ban after the log line was handled', async () => {
    const pending = handleBanObserved(
      db,
      { serverId: SERVER_ID, event: observedEvent() },
      { retryDelaysMs: [40, 400] },
    );
    const ledgerId = await new Promise<string>((resolve) =>
      setTimeout(() => void panelBan(new Date(NOW + 100)).then(resolve), 120),
    );

    await expect(pending).resolves.toEqual({ outcome: 'linked', moderationActionId: ledgerId });
  });

  it('gives up after the last retry', async () => {
    const started = Date.now();

    const result = await handleBanObserved(
      db,
      { serverId: SERVER_ID, event: observedEvent() },
      { retryDelaysMs: [20, 20] },
    );

    expect(result).toEqual({ outcome: 'unmatched' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(40);
  });

  it.each([
    ['a ban of another server', { serverId: OTHER_SERVER_ID }],
    ['a kick', { actionType: 'kick' }],
    ['a ban from long before the line', { createdAt: new Date(NOW - 10 * 60_000) }],
    ['a ban recorded long after the line', { createdAt: new Date(NOW + 10 * 60_000) }],
  ])('does not link %s', async (_label, values) => {
    await panelBan(new Date(NOW), values);

    const result = await handleBanObserved(
      db,
      { serverId: SERVER_ID, event: observedEvent() },
      { retryDelaysMs: [] },
    );

    expect(result).toEqual({ outcome: 'unmatched' });
  });

  it('matches the player by the EOS id when the SteamID in the line is not the one the panel holds', async () => {
    const ledgerId = await panelBan(new Date(NOW));
    const event = observedEvent({ payload: { steam_id64: '76561198199999999' } });

    const result = await handleBanObserved(db, { serverId: SERVER_ID, event });

    expect(result).toEqual({ outcome: 'linked', moderationActionId: ledgerId });
  });

  it('links a ban that was reverted before the line was handled', async () => {
    const ledgerId = await panelBan(new Date(NOW), { revertedAt: new Date(NOW + 1000) });

    const result = await handleBanObserved(db, { serverId: SERVER_ID, event: observedEvent() });

    expect(result).toEqual({ outcome: 'linked', moderationActionId: ledgerId });
  });

  it('pairs two bans of one player with their two log lines, closest first', async () => {
    const early = await panelBan(new Date(NOW - 30_000));
    const late = await panelBan(new Date(NOW + 30_000));
    const lateLine = observedEvent({ at: new Date(NOW + 29_000) });
    const earlyLine = observedEvent({ at: new Date(NOW - 29_000) });

    const first = await handleBanObserved(db, { serverId: SERVER_ID, event: lateLine });
    const second = await handleBanObserved(db, { serverId: SERVER_ID, event: earlyLine });

    expect(first).toEqual({ outcome: 'linked', moderationActionId: late });
    expect(second).toEqual({ outcome: 'linked', moderationActionId: early });
  });

  it('lets one ledger row be claimed by a single log line', async () => {
    const ledgerId = await panelBan(new Date(NOW));
    const [first, second] = await Promise.all([
      handleBanObserved(db, { serverId: SERVER_ID, event: observedEvent() }, { retryDelaysMs: [] }),
      handleBanObserved(db, { serverId: SERVER_ID, event: observedEvent() }, { retryDelaysMs: [] }),
    ]);

    expect([first.outcome, second.outcome].sort()).toEqual(['linked', 'unmatched']);
    expect(await contextOf(ledgerId)).toHaveProperty('game_observed_event_id');
  });

  it('reports a player the panel has never seen, without waiting for a ledger row', async () => {
    const event = observedEvent({
      payload: { steam_id64: '76561198188888888', eos_id: '0b02bbbb0b02bbbb0b02bbbb0b02bbbb' },
    });
    const started = Date.now();

    const result = await handleBanObserved(db, { serverId: SERVER_ID, event });

    expect(result).toEqual({ outcome: 'unknown_player' });
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('refuses a payload that does not satisfy the schema and any other event type', async () => {
    const malformed = observedEvent({ payload: { interval: '' } });
    const other = { ...observedEvent(), type: 'player.connected' as const };

    expect(await handleBanObserved(db, { serverId: SERVER_ID, event: malformed })).toEqual({
      outcome: 'invalid_payload',
    });
    expect(await handleBanObserved(db, { serverId: SERVER_ID, event: other })).toEqual({
      outcome: 'ignored',
    });
    expect(
      await db
        .select()
        .from(moderationActions)
        .where(and(eq(moderationActions.playerId, playerId))),
    ).toHaveLength(0);
  });
});
