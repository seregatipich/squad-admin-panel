import type { RconRefreshScope } from '@squad/shared-config';
import type { RconPause } from '@squad/shared-types';
import { PerServerSupervisor } from './supervisor/per-server.js';
import type { SupervisorOptions, Target } from './supervisor/types.js';

export type { SupervisorOptions, Target } from './supervisor/types.js';

/** True when the parameters that pick the TCP/UDP endpoint or the AUTH secret differ. */
function connectionChanged(a: Target, b: Target): boolean {
  return (
    a.host !== b.host ||
    a.port !== b.port ||
    a.password !== b.password ||
    a.queryPort !== b.queryPort
  );
}

export class RconSupervisor {
  private readonly targets = new Map<string, Target>();
  private readonly supervisors = new Map<string, PerServerSupervisor>();

  constructor(private readonly opts: SupervisorOptions) {}

  async reconcile(targets: Target[]): Promise<void> {
    const incoming = new Map(targets.map((t) => [t.serverId, t]));
    const added: string[] = [];
    const removed: string[] = [];
    const redialed: string[] = [];
    for (const [id, t] of incoming) {
      const previous = this.targets.get(id);
      if (this.supervisors.has(id) && previous && connectionChanged(previous, t)) {
        // The operator repointed the server (host/port/password edit on an
        // external server, or a rotated Rcon.cfg). The running supervisor
        // holds the old dial parameters, so replace it rather than let it
        // retry a dead endpoint until the next worker restart.
        // Unregister before awaiting: a reconcile that overlaps this one must
        // not find the old supervisor still registered and replace it too,
        // which would orphan whichever supervisor was created in between.
        const stale = this.supervisors.get(id);
        this.supervisors.delete(id);
        await stale?.stop();
        redialed.push(id);
      }
      if (!this.supervisors.has(id)) {
        const sup = new PerServerSupervisor(t, this.opts);
        this.supervisors.set(id, sup);
        this.targets.set(id, t);
        if (!redialed.includes(id)) added.push(id);
        void sup.start();
      } else {
        this.targets.set(id, t);
        this.supervisors.get(id)?.setPause(t.pause ?? null);
      }
    }
    for (const id of Array.from(this.supervisors.keys())) {
      if (!incoming.has(id)) {
        const stale = this.supervisors.get(id);
        this.supervisors.delete(id);
        this.targets.delete(id);
        await stale?.stop({ closeSessions: true });
        removed.push(id);
      }
    }
    if ((added.length || removed.length || redialed.length) && this.opts.diag) {
      const total = this.supervisors.size;
      void this.opts.diag.emit({
        component: 'worker-rcon',
        kind: 'rcon.targets.changed',
        severity: 'info',
        message: `targets changed: +${added.length}, -${removed.length}, ~${redialed.length}, total=${total}`,
        payload: { added, removed, redialed, total },
      });
    }
  }

  /**
   * Applies a pause change to one server at once (#194), without waiting for the next reconcile
   * pass, which stays the authority. Returns false when this worker does not manage the server.
   */
  setPause(serverId: string, pause: RconPause | null): boolean {
    const sup = this.supervisors.get(serverId);
    const target = this.targets.get(serverId);
    if (!sup || !target) return false;
    this.targets.set(serverId, { ...target, pause });
    sup.setPause(pause);
    return true;
  }

  async stop(): Promise<void> {
    for (const sup of this.supervisors.values()) await sup.stop();
    this.supervisors.clear();
    this.targets.clear();
  }

  size(): number {
    return this.supervisors.size;
  }

  /**
   * Whether the polling loops of the managed servers are alive, for the worker
   * heartbeat gate. Only servers with a live RCON connection are judged: one
   * that is down, redialling or never reachable has no loop to be stuck, so an
   * unreachable game server never makes the worker look stalled. The worker is
   * stalled when it holds connections and every one of them has been silent
   * longer than `staleAfterMs`; a single wedged server among healthy ones is
   * left to its own `rcon:status` (and the `stalled=` figure of the heartbeat
   * status) instead of taking the whole worker's heartbeat down.
   *
   * @param staleAfterMs - Longest silence of a connected server's loop.
   * @param now - Epoch ms to measure against; defaults to the current time.
   */
  isPolling(staleAfterMs: number, now: number = Date.now()): boolean {
    const silences = this.connectedSilences(now);
    return silences.length === 0 || silences.some((ms) => ms <= staleAfterMs);
  }

  /** Servers with a live RCON connection whose loop has been silent longer than `staleAfterMs`. */
  stalledServers(staleAfterMs: number, now: number = Date.now()): number {
    return this.connectedSilences(now).filter((ms) => ms > staleAfterMs).length;
  }

  private connectedSilences(now: number): number[] {
    const silences: number[] = [];
    for (const supervisor of this.supervisors.values()) {
      const silence = supervisor.loopSilenceMs(now);
      if (silence !== null) silences.push(silence);
    }
    return silences;
  }

  /**
   * Routes a refresh hint (see `RCON_REFRESH_CHANNEL`) to the server's
   * supervisor. `reason` is the log event that caused it; `match.started` and
   * `match.ended` also reset the server's squad history. Returns false when
   * this worker does not poll that server (it is stopped, or its hint raced a
   * reconcile) and the hint is dropped.
   */
  hint(serverId: string, scopes: RconRefreshScope[], reason?: string): boolean {
    const sup = this.supervisors.get(serverId);
    if (!sup) return false;
    sup.requestRefresh(scopes, reason);
    return true;
  }
}
