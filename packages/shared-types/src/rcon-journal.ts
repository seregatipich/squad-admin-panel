import { z } from 'zod';
import { RCON_COMMAND_SOURCE_MAX_LENGTH } from './rcon-commands.js';
import { classifyRconReply } from './rcon-outcome.js';

/**
 * Rows of the RCON command journal (#185, table `rcon_command_journal`), built from what a client
 * or a queue observed. Everything stored goes through {@link buildJournalRecord}, which redacts
 * free text and refuses to keep the connection's password, so the journal never holds more than
 * attribution needs: who sent which verb to which target, and what the game said back.
 */

/** Longest reply the journal keeps, in bytes. */
export const RCON_JOURNAL_REPLY_MAX_BYTES = 512;
/** Longest argument string the journal keeps, in characters. */
export const RCON_JOURNAL_ARGS_MAX_CHARS = 200;

export const RCON_JOURNAL_PHASES = [
  'sent',
  'replied',
  'timeout',
  'socket_closed',
  'client_closed',
  'refused',
  'rollup',
] as const;
export type RconJournalPhase = (typeof RCON_JOURNAL_PHASES)[number];

/**
 * The commands the panel's pollers send. A poll sent by the poller (or the idle keepalive) is not
 * journalled row by row: it is high-volume, read-only and its list replies hold player identities.
 * The check needs both the verb and the source, so a command outside this list is journalled in
 * full whoever sends it, and a poll verb sent by anything else as well.
 */
const POLL_VERBS: ReadonlySet<string> = new Set([
  'ListPlayers',
  'ListSquads',
  'ShowServerInfo',
  'ShowNextMap',
]);

/** Sources of the panel's own poll traffic. */
export const RCON_POLL_SOURCES: ReadonlySet<string> = new Set(['poll', 'keepalive']);

/**
 * How many leading arguments of a verb are kept as they are; the rest of the line is free text
 * (a warning, a reason, a broadcast) and is replaced by its length. `AdminBan <target> <length>
 * <reason>` keeps two.
 */
const KEPT_LEADING_ARGS: Readonly<Record<string, number>> = {
  AdminBroadcast: 0,
  AdminWarn: 1,
  AdminKick: 1,
  AdminBan: 2,
};

/** Verbs whose reply is a list of players or squads: only its size is kept. */
const LIST_REPLY_VERB = /^(?:List|Show)/;

/** Record fields that travel on the stream as text and are numbers again when read back. */
const NUMERIC_FIELDS: ReadonlySet<string> = new Set([
  'reply_bytes',
  'duration_ms',
  'poll_count',
  'poll_errors',
  'duration_max_ms',
]);

/** What a client or queue observed about one command. */
export interface RconJournalEvent {
  phase: RconJournalPhase;
  /** The command line as it was or would have been written to the socket; `null` when never built. */
  command: string | null;
  /** The command name when {@link command} is `null` (a refusal before the line was built). */
  verb?: string | null;
  requestId: string | null;
  source: string;
  actorPlayerId: string | null;
  /** A short stable code (`exec_timeout`, `stale`, ...), never raw error text. */
  reason?: string | null;
  reply?: string | null;
  durationMs?: number | null;
  /** The socket the command went out on; ties it to the `rcon.disconnected` diagnostic of that socket. */
  connectionId?: string | null;
  /** Epoch milliseconds the event is dated by, when not the moment it is written (a rollup's minute). */
  at?: number;
  /** Set on a `rollup` event: the polls of one verb in one minute; `durationMs` is their p95. */
  rollup?: { count: number; errors: number; maxDurationMs: number };
}

/** One stored row, as it travels on the journal stream and lands in `rcon_command_journal`. */
export const rconJournalRecordSchema = z.object({
  id: z.uuid(),
  ts: z.iso.datetime(),
  server_id: z.uuid(),
  request_id: z.string().nullable(),
  source: z.string().min(1).max(RCON_COMMAND_SOURCE_MAX_LENGTH),
  actor_player_id: z.uuid().nullable(),
  phase: z.enum(RCON_JOURNAL_PHASES),
  verb: z.string().min(1).max(100),
  args_redacted: z.string().nullable(),
  reason: z.string().max(200).nullable(),
  reply_redacted: z.string().nullable(),
  reply_bytes: z.number().int().nonnegative().nullable(),
  reply_verdict: z.enum(['rejected', 'unknown']).nullable(),
  duration_ms: z.number().int().nonnegative().nullable(),
  connection_id: z.uuid().nullable(),
  poll_count: z.number().int().nonnegative().nullable(),
  poll_errors: z.number().int().nonnegative().nullable(),
  duration_max_ms: z.number().int().nonnegative().nullable(),
});
export type RconJournalRecord = z.infer<typeof rconJournalRecordSchema>;

/**
 * Whether a command is the panel's own poll traffic, which the journal leaves out.
 *
 * @param command - The command line.
 * @param source - What the caller named as its source.
 */
export function isRconPollTraffic(command: string, source: string): boolean {
  return RCON_POLL_SOURCES.has(source) && POLL_VERBS.has(verbOf(command));
}

function verbOf(command: string): string {
  return command.trim().split(/\s+/, 1)[0] as string;
}

function scrubSecret(text: string, secret: string | undefined): string {
  return secret ? text.split(secret).join('[redacted]') : text;
}

function truncateBytes(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).byteLength <= maxBytes) return text;
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && encoder.encode(text.slice(0, end)).byteLength > maxBytes) end -= 1;
  return text.slice(0, end);
}

/**
 * Splits a command line into its verb and the arguments the journal may keep: the leading ones of
 * {@link KEPT_LEADING_ARGS} as written, the remaining free text as `[text N chars]`.
 */
function redactArguments(
  command: string,
  secret: string | undefined,
): { verb: string; args: string | null; freeText: string | null } {
  const trimmed = command.trim();
  const verb = verbOf(trimmed);
  const rest = trimmed.slice(verb.length).trim();
  if (rest === '') return { verb, args: null, freeText: null };
  const kept = KEPT_LEADING_ARGS[verb];
  if (kept === undefined) {
    return {
      verb,
      args: scrubSecret(rest, secret).slice(0, RCON_JOURNAL_ARGS_MAX_CHARS),
      freeText: null,
    };
  }
  const tokens = rest.split(/\s+/);
  const head = tokens.slice(0, kept);
  const freeText = rest.slice(head.join(' ').length).trim();
  const parts = [...head];
  if (freeText !== '') parts.push(`[text ${freeText.length} chars]`);
  return {
    verb,
    args: scrubSecret(parts.join(' '), secret).slice(0, RCON_JOURNAL_ARGS_MAX_CHARS),
    freeText: freeText === '' ? null : freeText,
  };
}

/**
 * Turns an observation into the row the journal stores.
 *
 * Redaction (all of it applies before anything is written):
 * - the connection's `password` never appears in any column;
 * - the free text of `AdminBroadcast`, `AdminWarn`, `AdminKick` and `AdminBan` is replaced by its
 *   length, and is also removed from a reply that echoes it; the target and ban length stay;
 * - the reply of a `List*` / `Show*` command is never stored, only its size;
 * - a stored reply is cut to {@link RCON_JOURNAL_REPLY_MAX_BYTES}.
 *
 * @param serverId - The server the command was sent to.
 * @param event - What was observed.
 * @param password - The connection's RCON password, to keep it out of the row.
 * @param now - Epoch milliseconds for `ts`.
 */
export function buildJournalRecord(
  serverId: string,
  event: RconJournalEvent,
  password?: string,
  now: number = Date.now(),
): RconJournalRecord {
  const { verb, args, freeText } = event.command
    ? redactArguments(event.command, password)
    : { verb: event.verb ?? 'unknown', args: null, freeText: null };

  let replyRedacted: string | null = null;
  let replyBytes: number | null = null;
  let replyVerdict: RconJournalRecord['reply_verdict'] = null;
  if (typeof event.reply === 'string') {
    replyBytes = new TextEncoder().encode(event.reply).byteLength;
    replyVerdict = classifyRconReply(event.reply).verdict === 'rejected' ? 'rejected' : 'unknown';
    if (!LIST_REPLY_VERB.test(verb)) {
      let text = scrubSecret(event.reply, password);
      if (freeText) text = text.split(freeText).join('[text]');
      replyRedacted = truncateBytes(text, RCON_JOURNAL_REPLY_MAX_BYTES);
    }
  }

  return {
    id: globalThis.crypto.randomUUID(),
    ts: new Date(event.at ?? now).toISOString(),
    server_id: serverId,
    request_id: event.requestId,
    source: event.source.slice(0, RCON_COMMAND_SOURCE_MAX_LENGTH) || 'unknown',
    actor_player_id: event.actorPlayerId,
    phase: event.phase,
    verb,
    args_redacted: args,
    reason: event.reason ?? null,
    reply_redacted: replyRedacted,
    reply_bytes: replyBytes,
    reply_verdict: replyVerdict,
    duration_ms: event.durationMs ?? null,
    connection_id: event.connectionId ?? null,
    poll_count: event.rollup?.count ?? null,
    poll_errors: event.rollup?.errors ?? null,
    duration_max_ms: event.rollup?.maxDurationMs ?? null,
  };
}

/**
 * Flattens a record into the field list of a stream entry (`XADD key * field value ...`); a `null`
 * field is left out and reads back as `null`.
 */
export function journalRecordToFields(record: RconJournalRecord): string[] {
  const fields: string[] = [];
  for (const [name, value] of Object.entries(record)) {
    if (value !== null) fields.push(name, String(value));
  }
  return fields;
}

/**
 * Reads a stream entry back into a record.
 *
 * @param fields - The flat field list of the entry.
 * @returns The record, or `null` when the entry is malformed (it is dropped, not retried).
 */
export function journalRecordFromFields(fields: string[]): RconJournalRecord | null {
  const map: Record<string, unknown> = {
    request_id: null,
    actor_player_id: null,
    args_redacted: null,
    reason: null,
    reply_redacted: null,
    reply_bytes: null,
    reply_verdict: null,
    duration_ms: null,
    connection_id: null,
    poll_count: null,
    poll_errors: null,
    duration_max_ms: null,
  };
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const name = fields[i] as string;
    const value = fields[i + 1] as string;
    map[name] = NUMERIC_FIELDS.has(name) ? Number(value) : value;
  }
  const parsed = rconJournalRecordSchema.safeParse(map);
  return parsed.success ? parsed.data : null;
}
