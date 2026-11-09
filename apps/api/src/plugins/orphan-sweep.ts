import fp from 'fastify-plugin';
import { fireAutoPrune } from '../lib/auto-prune.js';
import { cleanupOrphans } from '../lib/cleanup-orphans.js';

const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60_000;
const DEFAULT_DOCKER_PRUNE_INTERVAL_MS = 24 * 60 * 60_000;
const BOOT_DELAY_MS = 30_000;

interface OrphanSweepOptions {
  /** Orphan-sweep period; `HOST_ORPHAN_SWEEP_INTERVAL_MS`, validated in `AppConfig`. */
  sweepIntervalMs?: number;
  /** Docker prune period; `HOST_DOCKER_PRUNE_INTERVAL_MS`, validated in `AppConfig`. */
  dockerPruneIntervalMs?: number;
}

/**
 * Periodically removes host directories and containers whose UUID is no longer
 * in the `servers` table, and runs `docker system prune -af` on a daily timer
 * so build cache and unused images don't accumulate.
 *
 * The sweep trusts the database to describe this host, so `cleanupOrphans`
 * refuses to delete anything when it does not look like it does (no known
 * servers, or too many orphans; see its docstring and #209). A refusal is
 * logged on every tick and emitted once as a `host.orphan_sweep.refused` diag
 * event until a sweep runs normally again.
 *
 * The prune does not read the database at all: it removes only stopped
 * containers, unused images and build cache, never volumes, and the bridge
 * spares everything labelled `panel.preserve=true` (the squad-server image and
 * so every server container started from it, the sidecars, every panel image).
 * A wrong database therefore cannot widen it. It first runs one interval after
 * boot, never at boot, and the bridge spares objects younger than an hour (a
 * CI job on the same daemon may have just made them). It is skipped (warn log,
 * no audit row) on ticks where the bridge does not answer a ping.
 */
export default fp<OrphanSweepOptions>(async (app, opts) => {
  const sweepIntervalMs = opts.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
  const dockerPruneIntervalMs = opts.dockerPruneIntervalMs ?? DEFAULT_DOCKER_PRUNE_INTERVAL_MS;
  let orphanTimer: NodeJS.Timeout | null = null;
  let pruneTimer: NodeJS.Timeout | null = null;
  /** Reason of the refusal already reported as a diag event, so a lasting one is emitted once. */
  let reportedRefusal: string | null = null;

  const runOrphanSweep = async () => {
    try {
      const result = await cleanupOrphans({
        db: app.db,
        bridge: app.bridge,
        log: app.log,
      });
      if (result.refused) {
        if (reportedRefusal !== result.refused.reason) {
          reportedRefusal = result.refused.reason;
          await app.diag
            .emit({
              component: 'api',
              kind: 'host.orphan_sweep.refused',
              severity: 'warn',
              message: `orphan sweep refused (${result.refused.reason}): ${result.refused.orphan_uuids} of ${result.refused.inventoried_uuids} host server UUIDs have no servers row, ${result.refused.known_servers} rows known; nothing deleted`,
              payload: { ...result.refused },
            })
            .catch(() => undefined);
        }
        return;
      }
      reportedRefusal = null;
      const removed =
        result.removed_configs.length +
        result.removed_saved.length +
        result.removed_containers.length +
        result.removed_sidecar_containers.length +
        result.removed_sidecar_dirs.length;
      if (removed > 0 || result.errors.length > 0) {
        app.log.info(
          {
            removed_configs: result.removed_configs.length,
            removed_saved: result.removed_saved.length,
            removed_containers: result.removed_containers.length,
            removed_sidecar_containers: result.removed_sidecar_containers.length,
            removed_sidecar_dirs: result.removed_sidecar_dirs.length,
            errors: result.errors.length,
          },
          'orphan sweep',
        );
      }
    } catch (err) {
      app.log.warn({ err: (err as Error).message }, 'orphan sweep failed');
    }
  };

  // A scheduled prune that cannot even reach the bridge would only add a
  // 502 audit row per API boot; the outage is already surfaced by the
  // bridge heartbeat, so log and wait for the next tick instead.
  const runDockerPrune = async () => {
    try {
      await app.bridge.ping();
    } catch (err) {
      app.log.warn(
        { err: (err as Error).message },
        'periodic docker prune skipped: bridge unreachable',
      );
      return;
    }
    fireAutoPrune(app, 'periodic', null, null);
  };

  // Boot delay so the bridge connection is warm before the first sweep. The
  // first docker prune waits a full interval, so a restart never prunes while
  // a CI job on the same daemon runs.
  const bootTimer = setTimeout(() => {
    void runOrphanSweep();
    orphanTimer = setInterval(() => void runOrphanSweep(), sweepIntervalMs);
    pruneTimer = setInterval(() => void runDockerPrune(), dockerPruneIntervalMs);
  }, BOOT_DELAY_MS);

  app.addHook('onClose', async () => {
    clearTimeout(bootTimer);
    if (orphanTimer) clearInterval(orphanTimer);
    if (pruneTimer) clearInterval(pruneTimer);
  });
});
