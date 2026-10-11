import { automationRules, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * `serverExists` checks the target server before the rule is written, but the
 * server can be deleted between that check and the write. The foreign key then
 * rejects the write, and the route must still answer 404 `server_not_found`
 * (not a 500) and leave no rule behind. The race is staged by making the
 * existence lookup report a server that does not exist.
 */

let h: IntegrationHarness;
let existingServerId: string;

/** Makes every `select().from(servers)` answer one row, whatever the table holds. */
function reportServerAsExisting(serverId: string) {
  const realSelect = h.app.db.select.bind(h.app.db);
  vi.spyOn(h.app.db, 'select').mockImplementation(((...args: Parameters<typeof realSelect>) => {
    const builder = realSelect(...args);
    const realFrom = builder.from.bind(builder);
    builder.from = ((table: unknown) =>
      table === servers
        ? { where: () => ({ limit: async () => [{ id: serverId }] }) }
        : realFrom(table as never)) as typeof builder.from;
    return builder;
  }) as typeof h.app.db.select);
}

async function createRule(cookie: string, serverId: string) {
  return h.app.inject({
    method: 'POST',
    url: '/api/v1/automation-rules',
    headers: { cookie },
    payload: {
      name: `Race-${serverId}`,
      server_id: serverId,
      condition_type: 'chat_keyword',
      condition: { keyword: 'hello' },
      action_type: 'warn',
      action: { message: 'no greetings' },
      enabled: true,
    },
  });
}

describeIfDb('automation rules when the server vanishes after the existence check', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(943100) } });
    existingServerId = uuidv7();
    await h.db.insert(servers).values({
      id: existingServerId,
      displayName: 'Race Server',
      slug: `race-server-${existingServerId}`,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('answers 404 server_not_found on create and stores no rule', async () => {
    const cookie = await loginAsOwner(h);
    const ghostServerId = uuidv7();
    reportServerAsExisting(ghostServerId);

    const res = await createRule(cookie, ghostServerId);

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'server_not_found' });
    vi.restoreAllMocks();
    const rules = await h.db
      .select({ id: automationRules.id })
      .from(automationRules)
      .where(eq(automationRules.serverId, ghostServerId));
    expect(rules).toEqual([]);
  });

  it('answers 404 server_not_found on update and keeps the rule on its server', async () => {
    const cookie = await loginAsOwner(h);
    const created = await createRule(cookie, existingServerId);
    expect(created.statusCode).toBe(201);
    const ruleId = created.json<{ id: string }>().id;
    reportServerAsExisting(uuidv7());

    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/automation-rules/${ruleId}`,
      headers: { cookie },
      payload: { server_id: uuidv7() },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'server_not_found' });
    vi.restoreAllMocks();
    const [rule] = await h.db.select().from(automationRules).where(eq(automationRules.id, ruleId));
    expect(rule?.serverId).toBe(existingServerId);
  });
});
