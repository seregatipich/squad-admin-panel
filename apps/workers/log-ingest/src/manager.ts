import type { Diag } from '@squad/diag';

export interface TailHandle {
  abort(): void;
}

/** Panel-hosted container: `docker logs -f squad-<id>` through the host bridge. */
export interface ContainerTailSource {
  kind: 'container';
}

/** External server: `tail -F` of `SquadGame.log` over SSH on the game host. */
export interface SshTailSource {
  kind: 'ssh';
  host: string;
  port: number;
  username: string;
  /** Decrypted PEM private key; never logged or included in `sourceKey`. */
  privateKey: string;
  logPath: string;
  hostKeyFingerprint: string | null;
  /** Bumps when the stored key is regenerated so a live tail redials with the new one. */
  keyVersion: number;
}

export type TailSource = ContainerTailSource | SshTailSource;

export interface TailWanted {
  serverId: string;
  beaconPort: number;
  source: TailSource;
}

/**
 * Starts one tail. The factory must call `onDead` when the tail's stream ends
 * on its own (not through `abort()`), so the manager forgets it and the next
 * `reconcile()` dials a fresh one; a tail that reconnects internally (SSH)
 * never needs to call it.
 */
export type ManagedTailFactory = (wanted: TailWanted, onDead: () => void) => TailHandle;

/**
 * Identity of a tail's dial parameters. Two `TailWanted` with the same key
 * describe the same stream; a different key for an already-running server
 * means the operator repointed it (host/path/user/port/key) and the running
 * tail must be replaced. The private key material itself stays out of the
 * string — only its version is compared.
 */
export function tailSourceKey(wanted: TailWanted): string {
  const s = wanted.source;
  if (s.kind === 'container') return `container:${wanted.beaconPort}`;
  // The pinned host-key fingerprint is deliberately not part of the key: the
  // tail records it on first use, and that write must not trigger a redial.
  return ['ssh', wanted.beaconPort, s.host, s.port, s.username, s.logPath, s.keyVersion].join('|');
}

/** First wait before redialing a tail that died quickly; doubles per consecutive quick death. */
export const TAIL_BACKOFF_BASE_MS = 30_000;
/** Longest wait between redials of a tail that keeps dying quickly. */
export const TAIL_BACKOFF_MAX_MS = 120_000;
/** A tail that stayed up this long counts as healthy: its death is redialed at once and the backoff resets. */
export const TAIL_STABLE_MS = 60_000;

/** Redial state of a server whose tail died on its own. */
interface RedialState {
  /** Consecutive deaths of tails that did not reach {@link TAIL_STABLE_MS}. */
  quickDeaths: number;
  /** Earliest time (ms, per the manager's clock) a new tail may be dialed. */
  notBefore: number;
}

export class TailManager {
  private readonly aborters = new Map<string, () => void>();
  private readonly keys = new Map<string, string>();
  private readonly redial = new Map<string, RedialState>();
  private readonly now: () => number;

  /**
   * @param options.now clock in epoch ms; injectable so tests need no real waiting.
   *
   * A container that is stopped or missing (the panel still lists the server as
   * running) makes `docker logs -f` return at once, so without a backoff every
   * `reconcile()` tick would dial it again, opening a bridge socket each time.
   */
  constructor(
    private readonly factory: ManagedTailFactory,
    private readonly diag?: Diag,
    options: { now?: () => number } = {},
  ) {
    this.now = options.now ?? Date.now;
  }

  /** Books the death of a tail dialed at `startedAt` and schedules the earliest redial. */
  private recordDeath(serverId: string, startedAt: number): void {
    const diedAt = this.now();
    if (diedAt - startedAt >= TAIL_STABLE_MS) {
      this.redial.delete(serverId);
      return;
    }
    const quickDeaths = (this.redial.get(serverId)?.quickDeaths ?? 0) + 1;
    const wait = Math.min(TAIL_BACKOFF_BASE_MS * 2 ** (quickDeaths - 1), TAIL_BACKOFF_MAX_MS);
    this.redial.set(serverId, { quickDeaths, notBefore: diedAt + wait });
  }

  reconcile(wanted: TailWanted[]): {
    added: string[];
    removed: string[];
    replaced: string[];
    total: number;
  } {
    const incoming = new Map(wanted.map((t) => [t.serverId, t]));
    const added: string[] = [];
    const removed: string[] = [];
    const replaced: string[] = [];
    for (const [serverId, t] of incoming) {
      const key = tailSourceKey(t);
      const running = this.aborters.get(serverId);
      if (running && this.keys.get(serverId) !== key) {
        running();
        this.aborters.delete(serverId);
        this.redial.delete(serverId);
        replaced.push(serverId);
      }
      if (!this.aborters.has(serverId)) {
        if (this.now() < (this.redial.get(serverId)?.notBefore ?? 0)) continue;
        const startedAt = this.now();
        let registered: (() => void) | null = null;
        let diedBeforeRegistration = false;
        const handle = this.factory(t, () => {
          if (!registered) {
            this.recordDeath(serverId, startedAt);
            diedBeforeRegistration = true;
            return;
          }
          // A replaced or removed tail may still report its death later;
          // only forget the entry while it is still this tail's.
          if (this.aborters.get(serverId) !== registered) return;
          this.aborters.delete(serverId);
          this.keys.delete(serverId);
          this.recordDeath(serverId, startedAt);
        });
        if (diedBeforeRegistration) continue;
        registered = () => handle.abort();
        this.aborters.set(serverId, registered);
        this.keys.set(serverId, key);
        if (!replaced.includes(serverId)) added.push(serverId);
      }
    }
    for (const id of Array.from(this.aborters.keys())) {
      if (!incoming.has(id)) {
        this.aborters.get(id)?.();
        this.aborters.delete(id);
        this.keys.delete(id);
        removed.push(id);
      }
    }
    for (const id of Array.from(this.redial.keys())) {
      if (!incoming.has(id)) {
        this.redial.delete(id);
      }
    }
    const total = this.aborters.size;
    if ((added.length || removed.length || replaced.length) && this.diag) {
      this.diag
        .emit({
          component: 'worker-log-ingest',
          kind: 'tails.changed',
          severity: 'info',
          message: `tails changed: +${added.length}, -${removed.length}, ~${replaced.length}, total=${total}`,
          payload: { added, removed, replaced, total },
        })
        .catch(() => undefined);
    }
    return { added, removed, replaced, total };
  }

  size(): number {
    return this.aborters.size;
  }

  stopAll(): void {
    for (const abort of this.aborters.values()) abort();
    this.aborters.clear();
    this.keys.clear();
    this.redial.clear();
  }
}
