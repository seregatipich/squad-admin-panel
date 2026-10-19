/**
 * The orphan sweep wired as server.ts wires it, against a real migrated
 * database and a fake bridge that records every destructive call (#209): an API
 * booted on a host with server data but pointed at an empty database must not
 * delete any of it, while a populated database still gets its one real orphan
 * removed and audited.
 */
import { randomUUID } from 'node:crypto';
import { auditLog, servers } from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT, PANEL_SAVED_ROOT } from '@squad/shared-config';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildIntegrationApp, type IntegrationHarness, makeFakeBridge } from './harness.js';

/** The plugin's boot delay (`BOOT_DELAY_MS` in src/plugins/orphan-sweep.ts) plus a margin. */
const PAST_BOOT_DELAY_MS = 30_001;

interface HostInventory {
  configs: string[];
  saved: string[];
  containers: string[];
}

function recordingBridge(inventory: HostInventory) {
  const destructive: Array<{ method: string; target: string }> = [];
  const bridge = makeFakeBridge({
    directoryDelete: async ({ path }) => {
      destructive.push({ method: 'directoryDelete', target: path });
      return { removed: true };
    },
    containerStop: async ({ name }) => {
      destructive.push({ method: 'containerStop', target: name });
      return { status: 'ok' };
    },
    containerRm: async ({ name }) => {
      destructive.push({ method: 'containerRm', target: name });
      return { status: 'ok' };
    },
  });
  Object.assign(bridge, {
    listPanelDirs: async () => ({
      configs: inventory.configs,
      saved: inventory.saved,
      sidecars: [],
    }),
    listSquadContainers: async () => ({
      containers: inventory.containers.map((id) => `squad-${id}`),
      sidecars: [],
    }),
    dockerPrune: async () => ({ exit_code: 0, reclaimed_bytes: 0, reclaimed_human: '0B' }),
  });
  return { bridge, destructive };
}

let h: IntegrationHarness | undefined;

afterEach(async () => {
  await h?.cleanup();
  h = undefined;
  vi.useRealTimers();
});

async function bootWithSweep(bridge: ReturnType<typeof makeFakeBridge>) {
  // Only the timer functions are faked, and they keep advancing with real time,
  // so postgres.js and ioredis keep working while the test jumps the boot delay.
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    shouldAdvanceTime: true,
  });
  const harness = await buildIntegrationApp({ bridge, withOrphanSweep: true });
  h = harness;
  return harness;
}

describe('orphan sweep against a real database (#209)', () => {
  it('deletes nothing when the API boots against an empty database', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const { bridge, destructive } = recordingBridge({
      configs: [a, b],
      saved: [a, b],
      containers: [a],
    });
    const harness = await bootWithSweep(bridge);
    const emit = vi.spyOn(harness.app.diag, 'emit');
    const warn = vi.spyOn(harness.app.log, 'warn');

    await vi.advanceTimersByTimeAsync(PAST_BOOT_DELAY_MS);
    // The sweep has finished once it either reported a refusal or deleted something.
    await vi.waitFor(() => expect(emit.mock.calls.length + destructive.length).toBeGreaterThan(0));

    expect(destructive).toEqual([]);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'host.orphan_sweep.refused',
        severity: 'warn',
        payload: {
          reason: 'no_known_servers',
          known_servers: 0,
          inventoried_uuids: 2,
          orphan_uuids: 2,
        },
      }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'no_known_servers' }),
      expect.stringContaining('orphan sweep refused'),
    );
    const sweepAudits = await harness.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(eq(auditLog.actionType, 'host.cleanup_orphans'));
    expect(sweepAudits).toEqual([]);
  });

  it('still removes and audits a single orphan when the database knows the other server', async () => {
    const [known, orphan] = [randomUUID(), randomUUID()];
    const { bridge, destructive } = recordingBridge({
      configs: [known, orphan],
      saved: [known, orphan],
      containers: [known],
    });
    const harness = await bootWithSweep(bridge);
    await harness.db
      .insert(servers)
      .values({ id: known, displayName: 'Known', slug: `known-${known.slice(0, 8)}` });

    await vi.advanceTimersByTimeAsync(PAST_BOOT_DELAY_MS);
    await vi.waitFor(async () => {
      const rows = await harness.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(eq(auditLog.actionType, 'host.cleanup_orphans'));
      expect(rows).toHaveLength(1);
    });

    expect(destructive).toEqual([
      { method: 'directoryDelete', target: `${PANEL_CONFIGS_ROOT}/${orphan}` },
      { method: 'directoryDelete', target: `${PANEL_SAVED_ROOT}/${orphan}` },
    ]);
  });
});
