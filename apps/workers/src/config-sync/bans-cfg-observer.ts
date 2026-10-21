import type { BridgeClient } from '@squad/bridge-client';
import {
  BANS_CFG_CHANGED_KIND,
  type BansCfgLine,
  type DatabaseClient,
  diffBansCfgLines,
  extractBansCfgLines,
  insertEventEnvelope,
  loadBansCfgObservation,
} from '@squad/db';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import type { BansCfgChangedPayload } from '@squad/shared-types';
import type { Logger } from 'pino';
import { v7 as uuidv7 } from 'uuid';

/** Absolute path of a panel-hosted server's `Bans.cfg` on the bridge host. */
export function bansCfgPath(serverId: string): string {
  return `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Bans.cfg`;
}

export interface BansCfgObserverContext {
  db: DatabaseClient;
  bridge: Pick<BridgeClient, 'fileRead'>;
  log: Logger;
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
  const { db, bridge, log } = ctx;
  let content: string;
  try {
    content = (await bridge.fileRead({ path: bansCfgPath(serverId) })).content ?? '';
  } catch (err) {
    if (isFileNotFound(err)) return 'missing';
    log.warn({ serverId, err: (err as Error).message }, 'Bans.cfg observation read failed');
    return 'unreadable';
  }

  const current = extractBansCfgLines(content);
  const previous = await loadBansCfgObservation(db, serverId);
  const baseline = previous.baselineAt === null;
  const { added, removed } = diffBansCfgLines(previous.present, current);
  if (!baseline && added.length === 0 && removed.length === 0) return 'unchanged';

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
  return baseline ? 'baseline' : 'changed';
}
