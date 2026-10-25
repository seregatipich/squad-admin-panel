import {
  applyCombatEventsToDossier,
  type DossierCombatEvent,
  recomputeServerDailyStats,
} from '@squad/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { aggregateCombatStats } from '../../workers/src/log-ingest/match-roster/combat.js';
import { genuineTeamkill } from '../src/lib/teamkill-sql.js';
import { seedPlayer, seedServer } from './helpers/seed.js';
import { buildIntegrationApp, type IntegrationHarness } from './integration/harness.js';

/**
 * Regression for #271: one real teamkill is written as a damage row, a wound row and a death row
 * with the same attacker and `is_teamkill`, and every surface that counts teamkills has to agree on
 * it. The rule is death-based, like the kills and deaths of the dossier, the roster and the
 * leaderboards and the match roster; a teammate who was wounded and revived leaves no death and is
 * no teamkill, and a player who hit or killed themselves is never their own teamkill (#195).
 */

const DAY = '2020-01-06';
const AT = (time: string) => `${DAY}T${time}Z`;

describeIfDb('every teamkill surface counts the same crafted rows (#271)', () => {
  let h: IntegrationHarness;
  let serverId: string;
  let attacker: string;

  beforeAll(async () => {
    h = await buildIntegrationApp({ reusePublicSchema: true });
    serverId = await seedServer(h.db, 'Teamkill Rule Server');
    attacker = await seedPlayer(h.db, { name: 'Rule Attacker' });
    const killed = await seedPlayer(h.db, { name: 'Rule Killed' });
    const revived = await seedPlayer(h.db, { name: 'Rule Revived' });

    await h.db.execute(sql`
      INSERT INTO combat_events
        (event_type, server_id, attacker_player_id, victim_player_id, weapon, damage, is_teamkill, occurred_at)
      VALUES
        ('damage', ${serverId}::uuid, ${attacker}::uuid, ${killed}::uuid, 'BP_AK74', 40, true, ${AT('10:00:00')}::timestamptz),
        ('wound',  ${serverId}::uuid, ${attacker}::uuid, ${killed}::uuid, 'BP_AK74', 40, true, ${AT('10:00:00')}::timestamptz),
        ('death',  ${serverId}::uuid, ${attacker}::uuid, ${killed}::uuid, 'BP_AK74', NULL, true, ${AT('10:00:30')}::timestamptz),
        ('damage', ${serverId}::uuid, ${attacker}::uuid, ${revived}::uuid, 'BP_AK74', 40, true, ${AT('11:00:00')}::timestamptz),
        ('wound',  ${serverId}::uuid, ${attacker}::uuid, ${revived}::uuid, 'BP_AK74', 40, true, ${AT('11:00:00')}::timestamptz),
        ('damage', ${serverId}::uuid, ${attacker}::uuid, ${attacker}::uuid, 'BP_AK74', 40, true, ${AT('12:00:00')}::timestamptz),
        ('wound',  ${serverId}::uuid, ${attacker}::uuid, ${attacker}::uuid, 'BP_AK74', 40, true, ${AT('12:00:00')}::timestamptz),
        ('death',  ${serverId}::uuid, ${attacker}::uuid, ${attacker}::uuid, 'BP_AK74', NULL, true, ${AT('12:00:30')}::timestamptz)
    `);
  });

  afterAll(async () => {
    await h.db.execute(sql`DELETE FROM combat_events WHERE server_id = ${serverId}::uuid`);
    await h.db.execute(sql`DELETE FROM server_daily_stats WHERE day = ${DAY}::date`);
    await h.cleanup();
  });

  it('gives server_daily_stats, the API predicate, the match roster and the dossier one teamkill', async () => {
    await recomputeServerDailyStats(h.db.$client, { fromDay: DAY, toDay: DAY });
    const [daily] = await h.db.execute<{ teamkills: number }>(sql`
      SELECT teamkills FROM server_daily_stats
      WHERE server_id = ${serverId}::uuid AND day = ${DAY}::date
    `);

    const [predicate] = await h.db.execute<{ total: number }>(sql`
      SELECT COUNT(*)::int AS total FROM combat_events ce
      WHERE ce.server_id = ${serverId}::uuid AND ${genuineTeamkill('ce')}
    `);

    const rows = await h.db.execute<{
      eventType: DossierCombatEvent['eventType'];
      victimPlayerId: string;
      damage: number | null;
      occurredAt: string;
    }>(sql`
      SELECT event_type AS "eventType", victim_player_id AS "victimPlayerId", damage,
             occurred_at AS "occurredAt"
      FROM combat_events WHERE server_id = ${serverId}::uuid ORDER BY occurred_at, id
    `);
    await applyCombatEventsToDossier(
      h.db.$client,
      rows.map((row) => ({
        eventType: row.eventType,
        attackerPlayerId: attacker,
        victimPlayerId: row.victimPlayerId,
        weapon: 'BP_AK74',
        attackerVehicle: null,
        victimVehicle: null,
        damage: row.damage,
        isTeamkill: true,
        occurredAt: new Date(row.occurredAt),
      })),
    );
    const roster = aggregateCombatStats(
      rows.map((row) => ({
        kind: `combat_${row.eventType}`,
        payload: {
          attacker_player_id: attacker,
          victim_player_id: row.victimPlayerId,
          is_teamkill: true,
          damage: row.damage,
        },
      })),
    );
    const [dossier] = await h.db.execute<{ teamkills: number }>(sql`
      SELECT COALESCE(SUM(teamkills), 0)::int AS teamkills FROM player_weapon_stats
      WHERE player_id = ${attacker}::uuid
    `);

    expect({
      daily: daily?.teamkills,
      predicate: predicate?.total,
      roster: roster.byPlayer.get(attacker)?.teamkills,
      dossier: dossier?.teamkills,
    }).toEqual({ daily: 1, predicate: 1, roster: 1, dossier: 1 });
  });
});
