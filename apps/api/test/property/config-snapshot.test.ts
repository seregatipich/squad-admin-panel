import { fc, test } from '@fast-check/vitest';
import { configVersions, servers } from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from '../integration/harness.js';

/**
 * Issue #200, acceptance (5): the snapshot invariant of `persistVersion` as a property. No panel
 * write may replace on-disk bytes that no `config_versions` row of that file holds, whatever the
 * bytes look like (CRLF, no final newline, empty, non-ASCII) and whichever write path replaces
 * them (editor `PUT`, `drift/revert`, `restore`). `MOTD.cfg` carries no secret, so its stored
 * content is the raw bytes and can be compared with them directly.
 */

const OWNER_STEAM_ID = 76561198000200200n;
const FILE = 'MOTD.cfg';

type WriteOperation =
  | { kind: 'put'; content: string }
  | { kind: 'revert' }
  | { kind: 'restore_first' };

const textPiece = fc.constantFrom('a', 'b c', 'Привет', '\r\n', '\n', ' ', '//note', 'Banned:1:0');
/** Text built from pieces that include both line-ending styles; may be empty or lack a final newline. */
const fileText = fc.array(textPiece, { maxLength: 8 }).map((pieces) => pieces.join(''));

const writeOperation: fc.Arbitrary<WriteOperation> = fc.oneof(
  fileText.map((content) => ({ kind: 'put' as const, content })),
  fc.constant({ kind: 'revert' as const }),
  fc.constant({ kind: 'restore_first' as const }),
);

let h: IntegrationHarness;
let cookie: string;
let serverId: string;
let outOfBandSequence = 0;

function diskPath(): string {
  return `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/${FILE}`;
}

async function recordedContents(): Promise<string[]> {
  const rows = await h.db
    .select({ content: configVersions.content })
    .from(configVersions)
    .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, FILE)));
  return rows.map((row) => row.content);
}

async function apply(operation: WriteOperation): Promise<void> {
  const base = `/api/v1/servers/${serverId}/configs/${FILE}`;
  if (operation.kind === 'put') {
    const resp = await h.app.inject({
      method: 'PUT',
      url: base,
      headers: { cookie },
      payload: { content: operation.content },
    });
    expect(resp.statusCode, resp.body).toBe(200);
    return;
  }
  if (operation.kind === 'revert') {
    const resp = await h.app.inject({
      method: 'POST',
      url: `${base}/drift/revert`,
      headers: { cookie },
      payload: {},
    });
    expect(resp.statusCode, resp.body).toBe(200);
    return;
  }
  const [first] = await h.db
    .select({ id: configVersions.id })
    .from(configVersions)
    .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, FILE)))
    .orderBy(asc(configVersions.createdAt))
    .limit(1);
  const resp = await h.app.inject({
    method: 'POST',
    url: `${base}/restore/${first?.id}`,
    headers: { cookie },
    payload: {},
  });
  expect(resp.statusCode, resp.body).toBe(200);
}

describe('config write snapshot invariant', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: OWNER_STEAM_ID },
      bridge: makeFakeBridge(),
    });
    cookie = await loginAsOwner(h);
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: {
        display_name: 'Snapshot Property',
        slug: 'snapshot-property',
        game_port: 7792,
        query_port: 27168,
        beacon_port: 15003,
        rcon_port: 21117,
        max_players: 80,
        tickrate: 50,
        multihome: '0.0.0.0',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    serverId = created.json<{ id: string }>().id;
    await apply({ kind: 'put', content: 'initial panel text\r\n' });
  });

  afterAll(async () => {
    await h?.db.update(servers).set({ deletedAt: new Date() }).where(eq(servers.id, serverId));
    await h?.cleanup();
  });

  test.prop([fileText, fc.array(writeOperation, { minLength: 1, maxLength: 3 })], { numRuns: 25 })(
    'keeps every on-disk byte sequence a panel write replaces in history',
    async (outOfBandDisk, operations) => {
      for (const operation of operations) {
        // A fresh first line per operation: bytes some earlier write already recorded would make
        // the check below pass without the snapshot running.
        outOfBandSequence += 1;
        const disk = `// out-of-band ${outOfBandSequence}\n${outOfBandDisk}`;
        h.bridge.files.set(diskPath(), Buffer.from(disk, 'utf-8'));
        expect(await recordedContents()).not.toContain(disk);

        await apply(operation);

        expect(await recordedContents()).toContain(disk);
      }
    },
  );

  test.prop([fileText], { numRuns: 25 })(
    'writes the incoming bytes to disk and records them unchanged',
    async (content) => {
      await apply({ kind: 'put', content });

      expect(h.bridge.files.get(diskPath())?.toString('utf-8')).toBe(content);
      expect(await recordedContents()).toContain(content);
    },
  );
});
