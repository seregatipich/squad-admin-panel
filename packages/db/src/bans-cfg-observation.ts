import { parseBanLine } from '@squad/shared-config';
import { and, asc, eq } from 'drizzle-orm';
import type { DatabaseClient } from './client.js';
import { events } from './schema/events.js';

/**
 * Observation of a panel-hosted server's `Bans.cfg` (issue #196). `config-sync` reads the file
 * through the bridge on a timer and stores only what changed between two reads as `bans_cfg.changed`
 * events; the first read of a server is a `baseline` event holding every line. Folding the events
 * of a server in time order gives the lines the file holds now and the time each line appeared and
 * vanished, so no table of its own is needed. The functions below are the one definition of that
 * fold for the worker that writes the events and the API that reads them.
 */

/** `events.kind` of one observed change of a server's `Bans.cfg`. */
export const BANS_CFG_CHANGED_KIND = 'bans_cfg.changed';

/** One ban line reduced to what identifies it: the banned id and the unix expiry (`0` is permanent). */
export interface BansCfgLine {
  /** SteamID64 or EOS id, EOS ids lower-cased. */
  id: string;
  expiryUnix: number;
}

/** The lines that appeared in and vanished from the file between two reads. */
export interface BansCfgChange {
  added: BansCfgLine[];
  removed: BansCfgLine[];
}

/** A line's identity inside a file: the same id with another expiry is another line. */
function lineKey(line: BansCfgLine): string {
  return `${line.id}:${line.expiryUnix}`;
}

/**
 * Reads the ban lines of a `Bans.cfg` body with the shared line grammar (`parseBanLine`).
 * Duplicate lines count once; blank lines, comments and anything that is not a ban line are
 * ignored.
 *
 * @param content - The file body.
 * @returns The distinct lines in file order.
 */
export function extractBansCfgLines(content: string): BansCfgLine[] {
  const lines = new Map<string, BansCfgLine>();
  for (const raw of content.split(/\r\n|\n/)) {
    const parsed = parseBanLine(raw);
    if (parsed === null) continue;
    const line = { id: parsed.id, expiryUnix: parsed.expiryUnix };
    lines.set(lineKey(line), line);
  }
  return [...lines.values()];
}

/**
 * Compares the lines of the previous read with the current one.
 *
 * @param previous - The lines the last read left (see {@link BansCfgObservation.present}).
 * @param current - The lines of the file now.
 * @returns The lines only the current read has and the lines only the previous read had.
 */
export function diffBansCfgLines(
  previous: readonly BansCfgLine[],
  current: readonly BansCfgLine[],
): BansCfgChange {
  const previousKeys = new Set(previous.map(lineKey));
  const currentKeys = new Set(current.map(lineKey));
  return {
    added: current.filter((line) => !previousKeys.has(lineKey(line))),
    removed: previous.filter((line) => !currentKeys.has(lineKey(line))),
  };
}

/** A line the file holds now, with the read that first showed it. */
export interface PresentBansCfgLine extends BansCfgLine {
  seenAt: Date;
}

/** A line that was in the file and is no longer, with the read that first missed it. */
export interface GoneBansCfgLine extends BansCfgLine {
  seenAt: Date;
  /** The time of the first read after which the line was missing, not the moment of the edit. */
  goneAt: Date;
}

/** What the stored `bans_cfg.changed` events say about one server's `Bans.cfg`. */
export interface BansCfgObservation {
  /** The time of the first read of the file; `null` when the server was never observed. */
  baselineAt: Date | null;
  /** The lines the last read found. */
  present: PresentBansCfgLine[];
  /** Every line that vanished since the baseline. A line that came back is in {@link present} too. */
  gone: GoneBansCfgLine[];
}

function readLines(value: unknown): BansCfgLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): BansCfgLine[] => {
    const { id, expiry_unix: expiryUnix } = (item ?? {}) as Record<string, unknown>;
    return typeof id === 'string' && typeof expiryUnix === 'number' ? [{ id, expiryUnix }] : [];
  });
}

/**
 * Folds the `bans_cfg.changed` events of one server, oldest first. An `added` line opens a
 * presence (a line already present keeps its first `seenAt`), a `removed` line closes it.
 *
 * @param db - Database client or an open transaction.
 * @param serverId - The server.
 * @returns The observation; `baselineAt` is `null` when no event exists.
 */
export async function loadBansCfgObservation(
  db: Pick<DatabaseClient, 'select'>,
  serverId: string,
): Promise<BansCfgObservation> {
  const rows = await db
    .select({ occurredAt: events.occurredAt, payload: events.payload })
    .from(events)
    .where(and(eq(events.serverId, serverId), eq(events.kind, BANS_CFG_CHANGED_KIND)))
    .orderBy(asc(events.occurredAt), asc(events.eventId));

  const present = new Map<string, PresentBansCfgLine>();
  const gone: GoneBansCfgLine[] = [];
  let baselineAt: Date | null = null;
  for (const { occurredAt, payload } of rows) {
    const body = (payload ?? {}) as Record<string, unknown>;
    if (baselineAt === null) baselineAt = occurredAt;
    for (const line of readLines(body.removed)) {
      const open = present.get(lineKey(line));
      if (!open) continue;
      present.delete(lineKey(line));
      gone.push({ ...open, goneAt: occurredAt });
    }
    for (const line of readLines(body.added)) {
      if (!present.has(lineKey(line))) present.set(lineKey(line), { ...line, seenAt: occurredAt });
    }
  }
  return { baselineAt, present: [...present.values()], gone };
}

/** What the observation says about the `Bans.cfg` lines of one ledger ban. */
export interface BanLineStatus {
  /** A line of the player is in the file as of the last read. */
  lineInFile: boolean;
  /**
   * When the first read missed the player's lines after the ban was issued, having seen one of
   * them before; `null` while a line is in the file or when none was ever seen.
   */
  goneAt: Date | null;
  /** A line is in the file but every such line has expired, so the game no longer enforces it. */
  expiredInFile: boolean;
}

/**
 * Reads the status of one ledger ban's lines out of an observation.
 *
 * @param observation - The server's observation ({@link loadBansCfgObservation}).
 * @param ids - The ids the ban can be written under (SteamID64, EOS id, recorded target), any case.
 * @param issuedAt - When the ledger row was created; lines that vanished earlier belong to an older ban.
 * @param now - Reference time for the expiry of a present line.
 * @returns The status, or `null` when the server was never observed.
 */
export function resolveBanLineStatus(
  observation: BansCfgObservation,
  ids: readonly string[],
  issuedAt: Date,
  now: Date,
): BanLineStatus | null {
  if (observation.baselineAt === null) return null;
  const wanted = new Set(ids.map((id) => id.toLowerCase()));
  const present = observation.present.filter((line) => wanted.has(line.id));
  if (present.length > 0) {
    return {
      lineInFile: true,
      goneAt: null,
      expiredInFile: present.every(
        (line) => line.expiryUnix !== 0 && line.expiryUnix * 1000 <= now.getTime(),
      ),
    };
  }
  const vanished = observation.gone
    .filter((line) => wanted.has(line.id) && line.goneAt.getTime() > issuedAt.getTime())
    .map((line) => line.goneAt.getTime());
  return {
    lineInFile: false,
    goneAt: vanished.length > 0 ? new Date(Math.max(...vanished)) : null,
    expiredInFile: false,
  };
}
