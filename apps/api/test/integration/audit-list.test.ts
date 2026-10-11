import { randomUUID } from 'node:crypto';
import { players, roles } from '@squad/db/schema';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invalidateAllPermissionCaches } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { AUDIT_EXACT_COUNT_CAP } from '../../src/routes/audit.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

let h: IntegrationHarness;
let cookie: string;

interface AuditListBody {
  items: Array<{ id: string; action_type: string }>;
  total: number;
  total_is_estimate: boolean;
  page: number;
  page_size: number;
  next_cursor: string | null;
}

/** Appends `count` rows through the hash-chain trigger in one statement. */
async function appendAuditRows(count: number): Promise<void> {
  await h.db.execute(sql`
    INSERT INTO audit_log (actor_kind, actor_system_label, action_type, context, row_hash)
    SELECT 'system', 'test-audit-list', 'test.audit_list', jsonb_build_object('n', g), ''::bytea
    FROM generate_series(1, ${count}) g
  `);
}

async function exactCount(): Promise<number> {
  const rows = (await h.db.execute(
    sql`SELECT count(*)::int AS n FROM audit_log`,
  )) as unknown as Array<{ n: number }>;
  return (rows[0] as { n: number }).n;
}

async function allIdsNewestFirst(): Promise<string[]> {
  const rows = (await h.db.execute(
    sql`SELECT id::text AS id FROM audit_log ORDER BY id DESC`,
  )) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

async function list(query: string): Promise<AuditListBody> {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v1/audit?${query}`,
    headers: { cookie },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as AuditListBody;
}

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: 76561198000000613n } });
  cookie = await loginAsOwner(h);
});

afterAll(async () => {
  await h?.cleanup();
});

/** Seeds a panel user whose role carries `canViewIps` as given and returns its cookie. */
async function loginPanelUser(steamOffset: number, canViewIps: boolean): Promise<string> {
  const roleId = randomUUID();
  await h.db.insert(roles).values({
    id: roleId,
    name: `AuditReader${steamOffset}`,
    panelAccess: true,
    canViewIps,
  });
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64: testSteamId(steamOffset),
      canonicalName: `AuditReader${steamOffset}`,
      canonicalNameNormalized: `auditreader${steamOffset}`,
      roleId,
    })
    .returning({ id: players.id });
  if (!player) throw new Error('failed to seed the audit reader');
  invalidateAllPermissionCaches();
  const { token } = await createSession(h.db, h.redis, {
    playerId: player.id,
    ip: null,
    userAgent: 'audit-list-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

async function newestActorIp(asCookie: string): Promise<string | null> {
  const res = await h.app.inject({
    method: 'GET',
    url: '/api/v1/audit?page_size=1',
    headers: { cookie: asCookie },
  });
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as { items: Array<{ action_type: string; actor_ip: string | null }> };
  expect(body.items[0]?.action_type).toBe('test.audit_ip');
  return body.items[0]?.actor_ip ?? null;
}

describe('GET /api/v1/audit — actor_ip visibility', () => {
  it('shows actor_ip only to callers that hold player:view_ips', async () => {
    const withoutIps = await loginPanelUser(613101, false);
    const withIps = await loginPanelUser(613102, true);
    await h.db.execute(sql`
      INSERT INTO audit_log (actor_kind, actor_system_label, actor_ip, action_type, context, row_hash)
      VALUES ('system', 'test-audit-list', '203.0.113.7', 'test.audit_ip', '{}'::jsonb, ''::bytea)
    `);

    expect(await newestActorIp(cookie)).toBe('203.0.113.7');
    expect(await newestActorIp(withIps)).toBe('203.0.113.7');
    expect(await newestActorIp(withoutIps)).toBeNull();
  });
});

describe('GET /api/v1/audit — total and keyset pagination', () => {
  it('counts a small log exactly and pages it by cursor without gaps or repeats', async () => {
    await appendAuditRows(7);
    const expected = await allIdsNewestFirst();

    const first = await list('page_size=3');
    expect(first.total).toBe(await exactCount());
    expect(first.total_is_estimate).toBe(false);
    expect(first.items.map((r) => r.id)).toEqual(expected.slice(0, 3));
    expect(first.next_cursor).toBe(expected[2]);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const body = await list(`page_size=3${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...body.items.map((r) => r.id));
      cursor = body.next_cursor;
    } while (cursor !== null);
    expect(seen).toEqual(expected);
  });

  it('keeps OFFSET pages and matches them with the cursor pages', async () => {
    const first = await list('page=1&page_size=2');
    const offsetSecond = await list('page=2&page_size=2');
    const cursorSecond = await list(`page_size=2&cursor=${first.next_cursor}`);
    expect(offsetSecond.page).toBe(2);
    expect(cursorSecond.items.map((r) => r.id)).toEqual(offsetSecond.items.map((r) => r.id));
  });

  it('returns next_cursor null on the last page', async () => {
    const all = await list('page_size=200');
    expect(all.items.length).toBeLessThan(200);
    expect(all.next_cursor).toBeNull();
    const oldest = all.items.at(-1)?.id;
    const past = await list(`page_size=5&cursor=${oldest}`);
    expect(past.items).toEqual([]);
    expect(past.next_cursor).toBeNull();
  });

  it('rejects a malformed cursor', async () => {
    for (const bad of ['abc', '-1', '1.5', '12345678901234567890']) {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/audit?cursor=${encodeURIComponent(bad)}`,
        headers: { cookie },
      });
      expect(res.statusCode, bad).toBe(400);
    }
  });

  it('reports an estimate, never below the counted cap, once the log outgrows the cap', async () => {
    await appendAuditRows(AUDIT_EXACT_COUNT_CAP + 5 - (await exactCount()));
    const beforeAnalyze = await list('page_size=1');
    expect(beforeAnalyze.total_is_estimate).toBe(true);
    expect(beforeAnalyze.total).toBeGreaterThan(AUDIT_EXACT_COUNT_CAP);

    await h.db.execute(sql`ANALYZE audit_log`);
    const actual = await exactCount();
    const analysed = await list('page_size=1');
    expect(analysed.total_is_estimate).toBe(true);
    // ANALYZE samples every page of a table this small, so reltuples is near exact.
    expect(Math.abs(analysed.total - actual)).toBeLessThanOrEqual(actual * 0.05);
  });
});
