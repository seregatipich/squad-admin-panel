import { PANEL_CONFIGS_ROOT, PANEL_SAVED_ROOT } from '@squad/shared-config';
import { describe, expect, it, vi } from 'vitest';
import { type CleanupContext, cleanupOrphans } from '../src/lib/cleanup-orphans.js';

const KNOWN_UUID = 'aaaaaaaa-1111-1111-1111-111111111111';
const ORPHAN_UUID = 'bbbbbbbb-2222-2222-2222-222222222222';

function makeDb(knownIds: string[]) {
  return {
    select: vi.fn(() => ({
      from: vi.fn().mockResolvedValue(knownIds.map((id) => ({ id }))),
    })),
    insert: vi.fn().mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) }),
  };
}

function makeBridge(
  overrides: {
    configs?: string[];
    saved?: string[];
    containers?: string[];
    sidecarDirs?: string[];
    sidecarContainers?: string[];
    directoryDeleteResult?: { removed: boolean };
    directoryDeleteError?: Error;
    containerRmError?: Error;
  } = {},
) {
  return {
    listPanelDirs: vi.fn().mockResolvedValue({
      configs: overrides.configs ?? [],
      saved: overrides.saved ?? [],
      sidecars: overrides.sidecarDirs ?? [],
    }),
    listSquadContainers: vi.fn().mockResolvedValue({
      containers: (overrides.containers ?? []).map((id) => `squad-${id}`),
      sidecars: (overrides.sidecarContainers ?? []).map((id) => `rnsquadjs-${id}`),
    }),
    directoryDelete: vi.fn(async () => {
      if (overrides.directoryDeleteError) throw overrides.directoryDeleteError;
      return overrides.directoryDeleteResult ?? { removed: true };
    }),
    containerStop: vi.fn().mockResolvedValue({ exit_code: 0 }),
    containerRm: vi.fn(async () => {
      if (overrides.containerRmError) throw overrides.containerRmError;
      return { removed: true };
    }),
  };
}

function makeCtx(
  db: ReturnType<typeof makeDb>,
  bridge: ReturnType<typeof makeBridge>,
): CleanupContext {
  return {
    db: db as unknown as CleanupContext['db'],
    bridge: bridge as unknown as CleanupContext['bridge'],
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  };
}

describe('cleanupOrphans', () => {
  it('calls directoryDelete for orphan configs and saved dirs', async () => {
    const db = makeDb([KNOWN_UUID]);
    const bridge = makeBridge({
      configs: [KNOWN_UUID, ORPHAN_UUID],
      saved: [ORPHAN_UUID],
    });
    const ctx = makeCtx(db, bridge);

    const result = await cleanupOrphans(ctx);

    expect(bridge.directoryDelete).toHaveBeenCalledWith({
      path: `${PANEL_CONFIGS_ROOT}/${ORPHAN_UUID}`,
    });
    expect(bridge.directoryDelete).toHaveBeenCalledWith({
      path: `${PANEL_SAVED_ROOT}/${ORPHAN_UUID}`,
    });
    expect(result.removed_configs).toEqual([ORPHAN_UUID]);
    expect(result.removed_saved).toEqual([ORPHAN_UUID]);
  });

  it('calls containerStop then containerRm for orphan containers', async () => {
    const db = makeDb([KNOWN_UUID]);
    const bridge = makeBridge({ containers: [ORPHAN_UUID] });
    const ctx = makeCtx(db, bridge);

    const result = await cleanupOrphans(ctx);

    expect(bridge.containerStop).toHaveBeenCalledWith({
      name: `squad-${ORPHAN_UUID}`,
      timeout_sec: 10,
    });
    expect(bridge.containerRm).toHaveBeenCalledWith({ name: `squad-${ORPHAN_UUID}` });
    expect(result.removed_containers).toEqual([ORPHAN_UUID]);
  });

  it('treats "not found" containerRm errors as success', async () => {
    const db = makeDb([KNOWN_UUID]);
    const bridge = makeBridge({
      containers: [ORPHAN_UUID],
      containerRmError: new Error('no such container'),
    });
    const ctx = makeCtx(db, bridge);

    const result = await cleanupOrphans(ctx);

    expect(result.removed_containers).toEqual([ORPHAN_UUID]);
    expect(result.errors).toEqual([]);
  });

  it('records errors when directoryDelete fails', async () => {
    const db = makeDb([KNOWN_UUID]);
    const bridge = makeBridge({
      configs: [ORPHAN_UUID],
      directoryDeleteError: new Error('permission denied'),
    });
    const ctx = makeCtx(db, bridge);

    const result = await cleanupOrphans(ctx);

    expect(result.removed_configs).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      kind: 'configs',
      uuid: ORPHAN_UUID,
      error: 'permission denied',
    });
  });

  it('returns empty result when all dirs and containers are known', async () => {
    const db = makeDb([KNOWN_UUID]);
    const bridge = makeBridge({
      configs: [KNOWN_UUID],
      saved: [KNOWN_UUID],
      containers: [KNOWN_UUID],
    });
    const ctx = makeCtx(db, bridge);

    const result = await cleanupOrphans(ctx);

    expect(result.orphans_configs).toEqual([]);
    expect(result.orphans_saved).toEqual([]);
    expect(result.orphans_containers).toEqual([]);
    expect(result.removed_configs).toEqual([]);
    expect(bridge.directoryDelete).not.toHaveBeenCalled();
  });
});

describe('cleanupOrphans — RNSquadJS sidecars (#66)', () => {
  it('stops and removes an orphan sidecar and deletes its RCON-password config dir', async () => {
    const db = makeDb([KNOWN_UUID]);
    const bridge = makeBridge({ sidecarDirs: [ORPHAN_UUID], sidecarContainers: [ORPHAN_UUID] });

    const result = await cleanupOrphans(makeCtx(db, bridge));

    expect(bridge.containerStop).toHaveBeenCalledWith({
      name: `rnsquadjs-${ORPHAN_UUID}`,
      timeout_sec: 10,
    });
    expect(bridge.containerRm).toHaveBeenCalledWith({ name: `rnsquadjs-${ORPHAN_UUID}` });
    expect(bridge.directoryDelete).toHaveBeenCalledWith({
      path: `/run/squad-panel/rnsquadjs/${ORPHAN_UUID}`,
    });
    expect(result.removed_sidecar_containers).toEqual([ORPHAN_UUID]);
    expect(result.removed_sidecar_dirs).toEqual([ORPHAN_UUID]);
  });

  it('treats a bridge that predates sidecar listing as having no sidecars', async () => {
    const db = makeDb([]);
    const bridge = makeBridge();
    bridge.listPanelDirs.mockResolvedValue({ configs: [], saved: [] } as never);
    bridge.listSquadContainers.mockResolvedValue({ containers: [] } as never);

    const result = await cleanupOrphans(makeCtx(db, bridge));

    expect(result.orphans_sidecar_dirs).toEqual([]);
    expect(result.orphans_sidecar_containers).toEqual([]);
  });
});

/** `n` distinct strict UUIDs, distinguishable in failure output by their last group. */
function uuids(n: number, prefix = 'cccccccc'): string[] {
  return Array.from(
    { length: n },
    (_, i) => `${prefix}-3333-3333-3333-${String(i).padStart(12, '0')}`,
  );
}

function expectNothingDeleted(bridge: ReturnType<typeof makeBridge>) {
  expect(bridge.directoryDelete).not.toHaveBeenCalled();
  expect(bridge.containerStop).not.toHaveBeenCalled();
  expect(bridge.containerRm).not.toHaveBeenCalled();
}

describe('cleanupOrphans — sanity floor (#209)', () => {
  it('deletes nothing when the database knows no servers but the host has server data', async () => {
    const [a, b] = uuids(2) as [string, string];
    const db = makeDb([]);
    const bridge = makeBridge({
      configs: [a, b],
      saved: [a, b],
      containers: [a],
      sidecarDirs: [a],
      sidecarContainers: [a],
    });
    const ctx = makeCtx(db, bridge);

    const result = await cleanupOrphans(ctx);

    expectNothingDeleted(bridge);
    expect(result.refused).toEqual({
      reason: 'no_known_servers',
      known_servers: 0,
      inventoried_uuids: 2,
      orphan_uuids: 2,
    });
    expect(result.orphans_configs).toEqual([a, b]);
    expect(result.removed_configs).toEqual([]);
    expect(db.insert).not.toHaveBeenCalled();
    expect(ctx.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'no_known_servers' }),
      expect.stringContaining('orphan sweep refused'),
    );
  });

  it('deletes nothing when more orphans than the per-sweep ceiling are found', async () => {
    const known = uuids(10, 'dddddddd');
    const orphans = uuids(4);
    const db = makeDb(known);
    const bridge = makeBridge({ configs: [...known, ...orphans], saved: orphans });

    const result = await cleanupOrphans(makeCtx(db, bridge));

    expectNothingDeleted(bridge);
    expect(result.refused).toMatchObject({ reason: 'too_many_orphans', orphan_uuids: 4 });
  });

  it('deletes nothing when more than half of the inventoried servers look orphaned', async () => {
    const [known] = uuids(1, 'dddddddd') as [string];
    const orphans = uuids(2);
    const db = makeDb([known]);
    const bridge = makeBridge({ configs: [known, ...orphans] });

    const result = await cleanupOrphans(makeCtx(db, bridge));

    expectNothingDeleted(bridge);
    expect(result.refused).toMatchObject({
      reason: 'majority_orphaned',
      inventoried_uuids: 3,
      orphan_uuids: 2,
    });
  });

  it('still removes a single genuine orphan next to a known server', async () => {
    const db = makeDb([KNOWN_UUID]);
    const bridge = makeBridge({
      configs: [KNOWN_UUID, ORPHAN_UUID],
      saved: [KNOWN_UUID, ORPHAN_UUID],
      containers: [ORPHAN_UUID],
    });

    const result = await cleanupOrphans(makeCtx(db, bridge));

    expect(result.refused).toBeNull();
    expect(result.removed_configs).toEqual([ORPHAN_UUID]);
    expect(result.removed_saved).toEqual([ORPHAN_UUID]);
    expect(result.removed_containers).toEqual([ORPHAN_UUID]);
  });

  it('counts one orphaned server once across its dirs and containers', async () => {
    const known = uuids(4, 'dddddddd');
    const orphans = uuids(3);
    const db = makeDb(known);
    const bridge = makeBridge({
      configs: [...known, ...orphans],
      saved: orphans,
      containers: orphans,
      sidecarDirs: orphans,
      sidecarContainers: orphans,
    });

    const result = await cleanupOrphans(makeCtx(db, bridge));

    expect(result.refused).toBeNull();
    expect(result.removed_configs).toEqual(orphans);
    expect(result.removed_sidecar_containers).toEqual(orphans);
  });

  it('reports no refusal when there is nothing to delete, even with an empty database', async () => {
    const db = makeDb([]);
    const bridge = makeBridge();

    const result = await cleanupOrphans(makeCtx(db, bridge));

    expect(result.refused).toBeNull();
  });
});
