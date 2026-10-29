import { serverCredentials, serverSettings, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

const OWNER_STEAM_ID = 76561198222075001n;

let h: IntegrationHarness;

// One app + database per file: every test seeds its own server (unique id and
// slug) and only reads or writes rows keyed by it.
beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
});

afterAll(async () => {
  await h?.cleanup();
});

/** Inserts a server + settings + credentials row and returns the server id. */
async function seedServer(slug: string): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Test ${slug}`,
    slug,
    status: 'stopped',
  });
  await h.db.insert(serverSettings).values({
    serverId: id,
    installPath: `/var/lib/squad-panel/configs/${id}`,
    gamePort: 7787,
    queryPort: 27165,
    beaconPort: 15000,
    rconPort: 21114,
    maxPlayers: 80,
    tickrate: 50,
  });
  await h.db.insert(serverCredentials).values({
    serverId: id,
    rconPort: 21114,
    rconPasswordEncrypted: Buffer.alloc(64, 0x01),
  });
  return id;
}

describeIfDb('server settings without chat commands', () => {
  it('GET and PUT settings carry no chat-command fields', async () => {
    const serverId = await seedServer('chat-settings-removed');
    const cookie = await loginAsOwner(h);

    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: { max_players: 70 },
    });
    expect(put.statusCode).toBe(200);
    const putBody = put.json() as Record<string, unknown>;
    expect(putBody).not.toHaveProperty('chat_commands_enabled');
    expect(putBody).not.toHaveProperty('rules_text');

    const get = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}`,
      headers: { cookie },
    });
    expect(get.statusCode).toBe(200);
    const { settings } = get.json() as { settings: Record<string, unknown> };
    expect(settings).not.toHaveProperty('chat_commands_enabled');
    expect(settings).not.toHaveProperty('rules_text');
  });

  // Migration 0182 dropped the columns, so the strict PUT schema refuses the retired keys.
  it.each([
    ['chat_commands_enabled', { chat_commands_enabled: true }],
    ['rules_text', { max_players: 70, rules_text: null }],
  ])(
    'PUT settings with the retired %s key answers 400 and changes nothing',
    async (_key, payload) => {
      const serverId = await seedServer(`chat-settings-refused-${uuidv7()}`);
      const cookie = await loginAsOwner(h);
      const put = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${serverId}/settings`,
        headers: { cookie, 'content-type': 'application/json' },
        payload,
      });
      expect(put.statusCode).toBe(400);
      const [row] = await h.db
        .select({ maxPlayers: serverSettings.maxPlayers })
        .from(serverSettings)
        .where(eq(serverSettings.serverId, serverId));
      expect(row?.maxPlayers).toBe(80);
    },
  );

  // An update with nothing to set used to reach `.set({})` and answer 500.
  it('PUT settings with an empty body answers 200 and changes nothing', async () => {
    const serverId = await seedServer(`chat-settings-noop-${uuidv7()}`);
    const cookie = await loginAsOwner(h);
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/servers/${serverId}/settings`,
      headers: { cookie, 'content-type': 'application/json' },
      payload: {},
    });
    expect(put.statusCode).toBe(200);
    expect((put.json() as { max_players: number }).max_players).toBe(80);
  });
});
