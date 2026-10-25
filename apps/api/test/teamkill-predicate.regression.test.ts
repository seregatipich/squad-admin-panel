import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../src/lib/rbac.js';
import { createSession } from '../src/lib/sessions.js';
import { seedPlayer, seedServer } from './helpers/seed.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  makeFakeBridge,
} from './integration/harness.js';

/**
 * Regression for #195: combat rows written before 2026-09-28 flag a player who hit themselves as a
 * teamkill. Every reader of `combat_events.is_teamkill` has to exclude `attacker = victim` itself.
 */

const OWNER_STEAM_ID = 76561198290000000n + BigInt(Date.now() % 1_000_000_000);

describeIfDb('teamkill list ignores self-inflicted rows flagged as teamkills (#195)', () => {
  let h: IntegrationHarness;
  let cookie: string;
  let serverId: string;
  let selfHitter: string;
  let genuine: string;
  let victim: string;
  let splash: string;

  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: OWNER_STEAM_ID },
      bridge: makeFakeBridge(),
      reusePublicSchema: true,
    });
    invalidatePermissionCache(h.seed.ownerPlayerId!);
    const { token } = await createSession(h.db, h.redis, {
      playerId: h.seed.ownerPlayerId!,
      ip: null,
      userAgent: 'teamkill-predicate-test',
      ttlMs: 21_600_000,
    });
    cookie = `__Host-sid=${token}`;

    serverId = await seedServer(h.db, 'Teamkill Self Server');
    selfHitter = await seedPlayer(h.db, { name: 'Self Hitter' });
    genuine = await seedPlayer(h.db, { name: 'Genuine TK' });
    victim = await seedPlayer(h.db, { name: 'TK Victim' });
    splash = await seedPlayer(h.db, { name: 'Splash Damage' });

    await h.db.execute(sql`
      INSERT INTO combat_events
        (event_type, server_id, attacker_player_id, victim_player_id, weapon, is_teamkill, occurred_at)
      VALUES
        ('death', ${serverId}::uuid, ${selfHitter}::uuid, ${selfHitter}::uuid, 'BP_Soldier_RU_Medic', true, now() - interval '1 hour'),
        ('wound', ${serverId}::uuid, ${selfHitter}::uuid, ${selfHitter}::uuid, 'BP_Soldier_RU_Medic', true, now() - interval '1 hour'),
        ('death', ${serverId}::uuid, ${genuine}::uuid, ${victim}::uuid, 'BP_AK74M', true, now() - interval '2 hours'),
        ('damage', ${serverId}::uuid, ${splash}::uuid, ${victim}::uuid, 'BP_Frag', true, now() - interval '3 hours')
    `);
  });

  afterAll(async () => {
    await h.db.execute(sql`DELETE FROM combat_events WHERE server_id = ${serverId}::uuid`);
    await h.cleanup();
  });

  it('leaves a self-hitter out of the offender ranking', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/moderation/teamkills?serverId=${serverId}&sort=total&limit=10`,
      headers: { cookie },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { rows: Array<{ player_id: string; tk_total: number }> };
    expect(body.rows.map((row) => row.player_id)).toEqual([genuine]);
  });

  it('leaves a player who only damaged teammates out of the offender ranking (#271)', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${splash}/teamkills?serverId=${serverId}`,
      headers: { cookie },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { recent: unknown[] }).recent).toEqual([]);
  });

  it('shows no teamkill events for the self-hitter', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${selfHitter}/teamkills?serverId=${serverId}`,
      headers: { cookie },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { recent: unknown[] }).recent).toEqual([]);
  });
});

describe('every reader of combat_events.is_teamkill excludes self-inflicted rows (#195)', () => {
  const roots = [
    join(__dirname, '..', 'src', 'routes'),
    join(__dirname, '..', '..', '..', 'packages', 'db', 'src', 'statistics'),
    join(__dirname, '..', '..', '..', 'packages', 'db', 'src', 'dossier'),
  ];

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? sourceFiles(join(dir, entry.name))
        : entry.name.endsWith('.ts')
          ? [join(dir, entry.name)]
          : [],
    );
  }

  it('reads the flag in SQL only through genuineTeamkill or next to an attacker/victim test', () => {
    const offenders: string[] = [];
    for (const file of roots.flatMap(sourceFiles)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((text, index) => {
        if (!/\bis_teamkill\b/.test(text) || /^\s*(\*|\/\/)/.test(text)) return;
        if (/NOT\s+(\w+\.)?is_teamkill/.test(text)) return;
        // A column list entry or a response field only passes the flag through; it counts nothing.
        if (/^\s*(['"]is_teamkill['"],?|is_teamkill:)/.test(text)) return;
        const window = lines.slice(Math.max(0, index - 1), index + 3).join('\n');
        if (/genuineTeamkill|IS DISTINCT FROM/.test(window)) return;
        offenders.push(`${file}:${index + 1}: ${text.trim()}`);
      });
    }

    expect(offenders).toEqual([]);
  });
});
