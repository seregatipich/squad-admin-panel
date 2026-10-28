import type { DatabaseClient } from '@squad/db';
import { events, rconCommandJournal } from '@squad/db/schema';
import type { Diag } from '@squad/diag';
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm';

/**
 * Reconciliation of the game's own record of admin commands with the RCON command journal (#185).
 * The journal only sees the panel's sockets; anyone else holding the RCON password can speak the
 * protocol on a socket of their own. The game logs every admin command it executes
 * (`LogSquad: ADMIN COMMAND: <summary> from RCON`, parsed into `rcon.admin_command` events by
 * log-ingest), so a mutating command the game ran with no journal row near it did not come from the
 * panel's client.
 *
 * Limits, by design: the log line names the source `RCON`, never the sender, so a finding says
 * "not the panel" and nothing more; it needs a log source for the server (no events, no findings);
 * a journal write that failed open (a Redis outage, logged as "commands go out unrecorded") shows
 * up here as a finding as well.
 */

/** How far apart the game's log line and the journal's `sent` row of the same command may be. */
const MATCH_TOLERANCE_MS = 10_000;

/**
 * Summaries of commands that only read: other tools (a SquadJS fork, a hosting panel) poll with
 * them all the time and none of them changes the game. Only the forms below are known; every other
 * summary counts as a mutating command.
 */
const READ_ONLY_SUMMARY =
  /^(?:ListPlayers|ListSquads|ShowServerInfo|ShowNextMap|AdminListDisconnectedPlayers|ListDisconnectedPlayers)\b/i;

/** One server's game-side admin commands that no journal row accounts for. */
export interface UnjournaledFinding {
  serverId: string;
  /** How many commands the game ran that the journal does not hold. */
  count: number;
  /** First word of each such command's summary (no ids, no free text), at most five, oldest first. */
  verbs: string[];
  firstAt: Date;
  lastAt: Date;
}

export interface ReconcileWindow {
  /** Game-side commands from this instant (inclusive). */
  from: Date;
  /** Game-side commands up to this instant (exclusive). */
  to: Date;
}

/**
 * Parses the allowlist of known non-panel clients: comma-separated, case-insensitive regular
 * expressions matched against the summary of a game-side command. An empty value allows nothing.
 *
 * @param raw - The value of `RCON_RECONCILE_ALLOWED_SUMMARIES`.
 * @throws when an entry is not a valid regular expression.
 */
export function parseAllowedSummaries(raw: string | undefined): RegExp[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => new RegExp(entry, 'i'));
}

/**
 * Finds the mutating admin commands the game ran in the window that have no journal `sent` row
 * within {@link MATCH_TOLERANCE_MS}. Each journal row accounts for at most one game-side command, so
 * two game-side commands near one journal row leave one finding.
 *
 * @param db - Database client.
 * @param window - The game-side window to check.
 * @param allowedSummaries - Summaries of known non-panel clients, which are skipped.
 * @returns One finding per server that has unaccounted commands.
 */
export async function findUnjournaledCommands(
  db: DatabaseClient,
  window: ReconcileWindow,
  allowedSummaries: readonly RegExp[] = [],
): Promise<UnjournaledFinding[]> {
  const gameRows = await db
    .select({
      serverId: events.serverId,
      at: events.occurredAt,
      summary: sql<string>`${events.payload} ->> 'summary'`,
      source: sql<string>`${events.payload} ->> 'source'`,
    })
    .from(events)
    .where(
      and(
        eq(events.kind, 'rcon.admin_command'),
        gte(events.occurredAt, window.from),
        lt(events.occurredAt, window.to),
      ),
    )
    .orderBy(asc(events.occurredAt));
  const commands = gameRows.filter(
    (row) =>
      row.serverId !== null &&
      row.source === 'RCON' &&
      typeof row.summary === 'string' &&
      !READ_ONLY_SUMMARY.test(row.summary) &&
      !allowedSummaries.some((pattern) => pattern.test(row.summary)),
  );
  if (commands.length === 0) return [];

  const journalRows = await db
    .select({ serverId: rconCommandJournal.serverId, ts: rconCommandJournal.ts })
    .from(rconCommandJournal)
    .where(
      and(
        eq(rconCommandJournal.phase, 'sent'),
        gte(rconCommandJournal.ts, new Date(window.from.getTime() - MATCH_TOLERANCE_MS)),
        lt(rconCommandJournal.ts, new Date(window.to.getTime() + MATCH_TOLERANCE_MS)),
      ),
    )
    .orderBy(asc(rconCommandJournal.ts));
  const sentByServer = new Map<string, number[]>();
  for (const row of journalRows) {
    const times = sentByServer.get(row.serverId) ?? [];
    times.push(row.ts.getTime());
    sentByServer.set(row.serverId, times);
  }

  const findings = new Map<string, UnjournaledFinding>();
  for (const command of commands) {
    const serverId = command.serverId as string;
    const times = sentByServer.get(serverId) ?? [];
    const matched = times.findIndex(
      (sentAt) => Math.abs(sentAt - command.at.getTime()) <= MATCH_TOLERANCE_MS,
    );
    if (matched !== -1) {
      times.splice(matched, 1);
      continue;
    }
    const finding = findings.get(serverId) ?? {
      serverId,
      count: 0,
      verbs: [],
      firstAt: command.at,
      lastAt: command.at,
    };
    finding.count += 1;
    finding.lastAt = command.at;
    if (finding.verbs.length < 5) finding.verbs.push(command.summary.split(/\s+/, 1)[0] as string);
    findings.set(serverId, finding);
  }
  return [...findings.values()];
}

/**
 * How long a game-side command may sit unchecked: log-ingest tails the log with a delay, and the
 * journal row travels through a Redis stream, so a command is only judged once both had time.
 */
export const RECONCILE_LAG_MS = 120_000;

/**
 * The periodic pass: each run checks the game-side commands since the previous run (up to
 * {@link RECONCILE_LAG_MS} ago) and raises one `rcon.unjournaled_command` diagnostic per server
 * that has unaccounted commands. The first run starts at the worker's own start, so history from
 * before it is not reported. A failed run leaves the window where it was, so the next run covers it again (a diagnostic already
 * raised by the failed run may be raised twice).
 */
export class JournalReconciler {
  private checkedUntil: Date;

  constructor(
    private readonly deps: {
      db: DatabaseClient;
      diag: Diag;
      allowedSummaries: readonly RegExp[];
      now?: () => number;
    },
  ) {
    this.checkedUntil = new Date((deps.now ?? Date.now)() - RECONCILE_LAG_MS);
  }

  /** Runs one pass and returns what it found. */
  async run(): Promise<UnjournaledFinding[]> {
    const to = new Date((this.deps.now ?? Date.now)() - RECONCILE_LAG_MS);
    if (to <= this.checkedUntil) return [];
    const findings = await findUnjournaledCommands(
      this.deps.db,
      { from: this.checkedUntil, to },
      this.deps.allowedSummaries,
    );
    for (const finding of findings) {
      await this.deps.diag.emit({
        component: 'worker-rcon',
        kind: 'rcon.unjournaled_command',
        severity: 'warn',
        serverId: finding.serverId,
        message: `${finding.count} admin command(s) ran on the game that did not come through the panel's RCON client`,
        payload: {
          count: finding.count,
          verbs: finding.verbs,
          first_at: finding.firstAt.toISOString(),
          last_at: finding.lastAt.toISOString(),
        },
      });
    }
    this.checkedUntil = to;
    return findings;
  }
}
