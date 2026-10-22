import { setTimeout as sleep } from 'node:timers/promises';
import type { BridgeClient } from '@squad/bridge-client';
import {
  BANS_CFG_CHANGED_KIND,
  BANS_CFG_CHECKPOINT_KIND,
  type BansCfgLine,
  compactGoneLines,
  type DatabaseClient,
  diffBansCfgLines,
  extractBansCfgLines,
  type InForceLedgerBan,
  insertEventEnvelope,
  loadBansCfgObservation,
} from '@squad/db';
import { events, moderationActions, players } from '@squad/db/schema';
import { isBanInForce, PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import type { BansCfgChangedPayload, BansCfgCheckpointPayload } from '@squad/shared-types';
import { and, eq, isNull, lt } from 'drizzle-orm';
import type { Logger } from 'pino';
import { v7 as uuidv7 } from 'uuid';

/** Absolute path of a panel-hosted server's `Bans.cfg` on the bridge host. */
export function bansCfgPath(serverId: string): string {
  return `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Bans.cfg`;
}

/** How old the newest `bans_cfg.checkpoint` of a server may get before the next tick stores a new one. */
export const BANS_CFG_CHECKPOINT_INTERVAL_MS = 24 * 60 * 60_000;

/** How long a read that shows a line gone waits before the confirming second read. */
const REMOVAL_CONFIRM_DELAY_MS = 1000;

export interface BansCfgObserverContext {
  db: DatabaseClient;
  bridge: Pick<BridgeClient, 'fileRead'>;
  log: Logger;
  /** Pause before the confirming read of a removal; defaults to one second, tests pass `0`. */
  removalConfirmDelayMs?: number;
}

/**
 * - `baseline`: the first read of the server, every line was recorded.
 * - `changed`: lines appeared or vanished since the last read and were recorded.
 * - `unchanged`: the file holds the lines of the last read; nothing was written.
 * - `missing`: the server has no `Bans.cfg` (not installed yet, or removed); nothing was
 *   recorded, because a missing file says nothing about the lines.
 * - `unreadable`: the bridge failed; nothing was recorded and the next tick retries.
 */
export type BansCfgObservationOutcome =
  | 'baseline'
  | 'changed'
  | 'unchanged'
  | 'missing'
  | 'unreadable';

function isFileNotFound(err: unknown): boolean {
  const { code, message } = err as { code?: string; message?: string };
  return (
    code === 'not_found' ||
    code === 'no_such_file' ||
    code === 'ENOENT' ||
    /no such file|not_found|enoent/i.test(message ?? '')
  );
}

function toPayloadLines(lines: readonly BansCfgLine[]): BansCfgChangedPayload['added'] {
  return lines.map((line) => ({ id: line.id, expiry_unix: line.expiryUnix }));
}

/**
 * Reads the ban lines of a server's `Bans.cfg` through the bridge.
 *
 * @returns The distinct lines, `'missing'` when the file does not exist, `'unreadable'` (warned)
 * when the bridge failed.
 */
async function readLines(
  ctx: BansCfgObserverContext,
  serverId: string,
): Promise<BansCfgLine[] | 'missing' | 'unreadable'> {
  try {
    const { content } = await ctx.bridge.fileRead({ path: bansCfgPath(serverId) });
    return extractBansCfgLines(content ?? '');
  } catch (err) {
    if (isFileNotFound(err)) return 'missing';
    ctx.log.warn({ serverId, err: (err as Error).message }, 'Bans.cfg observation read failed');
    return 'unreadable';
  }
}

/**
 * The server's ledger bans that are in force at `now`, with every id each can be written under in
 * `Bans.cfg` (the same ids `loadEffectiveBans` looks up). They decide which old vanishes a
 * checkpoint must keep (see `compactGoneLines`).
 */
async function loadInForceLedgerBans(
  db: DatabaseClient,
  serverId: string,
  now: Date,
): Promise<InForceLedgerBan[]> {
  const rows = await db
    .select({
      createdAt: moderationActions.createdAt,
      context: moderationActions.context,
      steamId64: players.steamId64,
      eosId: players.eosId,
    })
    .from(moderationActions)
    .innerJoin(players, eq(players.id, moderationActions.playerId))
    .where(
      and(
        eq(moderationActions.serverId, serverId),
        eq(moderationActions.actionType, 'ban'),
        isNull(moderationActions.revertedAt),
      ),
    );
  return rows
    .filter((row) =>
      isBanInForce((row.context ?? {}) as Record<string, unknown>, row.createdAt, now.getTime()),
    )
    .map((row) => ({
      createdAt: row.createdAt,
      ids: [
        row.steamId64?.toString(),
        row.eosId,
        (row.context as { target?: unknown } | null)?.target,
      ].filter((id): id is string => typeof id === 'string' && id !== ''),
    }));
}

/**
 * Stores the server's whole observation as a `bans_cfg.checkpoint` event when none exists or the
 * newest is older than {@link BANS_CFG_CHECKPOINT_INTERVAL_MS}, then deletes the older ones. The
 * observation is reloaded, so a change stored earlier in the same tick is part of it; the
 * checkpoint carries the same time as that change, which is why the loader reads changes strictly
 * after the checkpoint. `gone` is shrunk by `compactGoneLines` to the vanishes a reader can still
 * ask for, so a checkpoint does not grow with every id ever banned.
 */
async function checkpointWhenDue(
  db: DatabaseClient,
  serverId: string,
  newestCheckpointAt: Date | null,
  now: Date,
): Promise<void> {
  if (
    newestCheckpointAt !== null &&
    now.getTime() - newestCheckpointAt.getTime() < BANS_CFG_CHECKPOINT_INTERVAL_MS
  ) {
    return;
  }
  const observation = await loadBansCfgObservation(db, serverId);
  if (observation.baselineAt === null) return;

  const gone = compactGoneLines(
    observation.gone,
    now,
    await loadInForceLedgerBans(db, serverId, now),
  );
  const payload: BansCfgCheckpointPayload = {
    baseline_at: observation.baselineAt.toISOString(),
    present: observation.present.map((line) => ({
      id: line.id,
      expiry_unix: line.expiryUnix,
      seen_at: line.seenAt.toISOString(),
    })),
    gone: gone.map((line) => ({
      id: line.id,
      expiry_unix: line.expiryUnix,
      seen_at: line.seenAt.toISOString(),
      gone_at: line.goneAt.toISOString(),
    })),
  };
  await insertEventEnvelope(db, {
    event_id: uuidv7(),
    server_id: serverId,
    ts: now.toISOString(),
    type: BANS_CFG_CHECKPOINT_KIND,
    version: 1,
    actor: { kind: 'system', id: 'config-sync' },
    correlation_id: null,
    payload,
  });
  await db
    .delete(events)
    .where(
      and(
        eq(events.serverId, serverId),
        eq(events.kind, BANS_CFG_CHECKPOINT_KIND),
        lt(events.occurredAt, now),
      ),
    );
}

/**
 * Reads one panel-hosted server's `Bans.cfg` through the bridge and records what changed since the
 * previous read as a `bans_cfg.changed` event (issue #196, file-based observation). The previous
 * read is not kept anywhere else: it is the fold of the server's stored events
 * (`loadBansCfgObservation`), so a restart or a second worker instance loses nothing, and two
 * instances racing on the same change only store the same fact twice, which the fold tolerates.
 *
 * The recorded time is the time of this read, so a line removed by hand shows as gone at the first
 * tick that noticed it. The file is only read: nothing is written to the host, no RCON command is
 * sent, no ledger row is touched. A missing file or a bridge failure records nothing, so a server
 * whose file is briefly unavailable is not reported as having lifted every ban.
 *
 * A read that shows a line gone is repeated after {@link BansCfgObserverContext.removalConfirmDelayMs}
 * and only the second read is recorded: a file the game is rewriting can be read half-written, and
 * that must not show as every ban removed and re-added. Once a day the whole observation is also
 * stored as a `bans_cfg.checkpoint` so the fold stays short (see {@link checkpointWhenDue}).
 *
 * @param ctx - Database, bridge (only `fileRead` is used) and logger.
 * @param serverId - A non-deleted `container` server.
 * @param now - The time recorded on the event.
 * @returns What the read led to.
 */
export async function observeBansCfg(
  ctx: BansCfgObserverContext,
  serverId: string,
  now: Date = new Date(),
): Promise<BansCfgObservationOutcome> {
  const { db, log } = ctx;
  let current = await readLines(ctx, serverId);
  if (typeof current === 'string') return current;

  const previous = await loadBansCfgObservation(db, serverId);
  const baseline = previous.baselineAt === null;
  let { added, removed } = diffBansCfgLines(previous.present, current);
  if (!baseline && removed.length > 0) {
    await sleep(ctx.removalConfirmDelayMs ?? REMOVAL_CONFIRM_DELAY_MS);
    const confirming = await readLines(ctx, serverId);
    if (typeof confirming === 'string') return confirming;
    current = confirming;
    ({ added, removed } = diffBansCfgLines(previous.present, current));
  }
  if (!baseline && added.length === 0 && removed.length === 0) {
    await checkpointWhenDue(db, serverId, previous.checkpointAt, now);
    return 'unchanged';
  }

  const payload: BansCfgChangedPayload = {
    baseline,
    added: toPayloadLines(added),
    removed: toPayloadLines(removed),
    lines_total: current.length,
  };
  await insertEventEnvelope(db, {
    event_id: uuidv7(),
    server_id: serverId,
    ts: now.toISOString(),
    type: BANS_CFG_CHANGED_KIND,
    version: 1,
    actor: { kind: 'system', id: 'config-sync' },
    correlation_id: null,
    payload,
  });
  log.info(
    { serverId, baseline, added: added.length, removed: removed.length, total: current.length },
    'Bans.cfg change observed',
  );
  await checkpointWhenDue(db, serverId, previous.checkpointAt, now);
  return baseline ? 'baseline' : 'changed';
}
