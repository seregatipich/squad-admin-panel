import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { RconSupervisor, type Target } from '../../src/rcon/supervisor.js';

const DATABASE_URL = process.env.DATABASE_URL;

interface LayerSeedLookup {
  resolveLayerIsSeed(layerId: string): Promise<boolean | null>;
}

const target: Target = {
  serverId: 'srv-layer-ids',
  host: '127.0.0.1',
  port: 29101,
  queryPort: 27165,
  password: 'pw',
};

let sql: ReturnType<typeof postgres>;
let supervisor: RconSupervisor;
let lookup: LayerSeedLookup;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });
  supervisor = new RconSupervisor({
    db: drizzle(sql, { schema }) as unknown as DatabaseClient,
    redis: {
      set: vi.fn().mockResolvedValue('OK'),
      publish: vi.fn().mockResolvedValue(0),
      xadd: vi.fn().mockResolvedValue('0-0'),
    } as never,
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: vi.fn().mockReturnThis(),
    } as never,
    diag: { emit: vi.fn().mockResolvedValue(undefined) } as never,
  });
  await supervisor.reconcile([target]);
  const children = (supervisor as unknown as { supervisors: Map<string, LayerSeedLookup> })
    .supervisors;
  lookup = children.get(target.serverId) as LayerSeedLookup;
});

afterAll(async () => {
  await supervisor?.stop();
  await sql?.end({ timeout: 5 });
});

describeIfDb(
  'PerServerSupervisor layer is_seed lookup against the Squad 10.6 catalog (#260)',
  () => {
    it('resolves the layer ids the game reports, seed and non-seed', async () => {
      await expect(lookup.resolveLayerIsSeed('Sumari_Seed_v1')).resolves.toBe(true);
      await expect(lookup.resolveLayerIsSeed('Manicouagan_Seed_v2_CL')).resolves.toBe(true);
      await expect(lookup.resolveLayerIsSeed('Anvil_RAAS_v1')).resolves.toBe(false);
    });

    it('does not find a layer by its id with spaces', async () => {
      await expect(
        lookup.resolveLayerIsSeed('Anvil_RAAS_v1'.replaceAll('_', ' ')),
      ).resolves.toBeNull();
    });
  },
);
