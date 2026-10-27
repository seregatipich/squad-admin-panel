/**
 * In-game chat commands (AUTO-4, #75).
 *
 * Recognizes `!stats`, `!rules`, and `!report` on a {@link ParsedChat} line,
 * answers the requesting player over RCON (an `AdminWarn` enqueued to
 * worker-rcon's command stream), and appends one history row to
 * `chat_command_invocations`. `responded` is true only when the reply can have reached the game:
 * worker-rcon's result is read (`sendRconCommand`), and a reply dropped before the game,
 * rejected by it or not queued leaves `responded = false` and `response_source = 'none'`.
 *
 * `!report` is special: REPORT-1 already owns the report record. The ingestor
 * fires `onReport` for the same log line
 * (`apps/workers/src/log-ingest/parser/ingest.ts`), and
 * `apps/workers/src/log-ingest/report/store.ts` writes the `player_reports`
 * row + `player_report` event (which DISCORD-2 turns into a notification). So
 * this handler must NOT create a second report row or event for `!report` — it
 * only logs the AUTO-4 invocation and sends an acknowledgement.
 *
 * The per-server `chat_commands_enabled` toggle lets operators disable
 * panel-owned chat commands where an RNSquadJS sidecar runs its own
 * `chatCommands` (see the RNSquadJS migration design), avoiding double replies.
 */

import { type PlayerIdCache, resolvePlayerId } from '@squad/chat-ingest';
import {
  type ChatCommandName,
  type ChatCommandResponseSource,
  chatCommandInvocations,
  type DatabaseClient,
  playerStatPeriods,
  serverSettings,
} from '@squad/db';
import {
  dispatchRconCommand,
  isRconDispatchUndelivered,
  type RconDispatchLabel,
  type RconOperatorCommandName,
  summarizeRconDispatch,
} from '@squad/shared-types';
import { and, eq, isNull, or } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { ParsedChat } from '../parser/chat.js';

/** worker-rcon caps `AdminWarn`/`AdminBroadcast` text (BROADCAST_MAX_CHARS) and rejects CR/LF/NUL. */
const MAX_WARN_CHARS = 300;

/**
 * Collapses whitespace/newlines and truncates so any message — including a
 * user-configured `rules_text` — is a single line within worker-rcon's cap and
 * cannot be rejected by its `assertSafeSingleLineText` guard.
 */
function toWarnMessage(text: string): string {
  const single = text
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return single.length > MAX_WARN_CHARS ? single.slice(0, MAX_WARN_CHARS) : single;
}

/**
 * Minimal redis surface for an RCON command: enqueue it onto worker-rcon's stream (`xadd`) and
 * read the stored result (`get`).
 */
export interface RconEnqueue {
  xadd(key: string, ...args: (string | number)[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
}

/**
 * Redis surface for chat-triggered handlers: the RCON enqueue plus the
 * `SET NX EX` used to claim a per-player cooldown.
 */
export interface ChatRedis extends RconEnqueue {
  set(key: string, value: string, mode: 'EX', seconds: number, flag: 'NX'): Promise<unknown>;
}

/** How long one player waits before the same chat command is answered again. */
const CHAT_COMMAND_COOLDOWN_SECONDS = 10;

/**
 * Stable per-player identity of a chat line for cooldown keys: EOS id first,
 * then SteamID, then the display name when the line carries no ids.
 */
export function chatSenderIdentity(chat: ParsedChat): string {
  return chat.eosId ?? chat.steamId64 ?? `name:${chat.playerName}`;
}

export interface ChatCommandOutcome {
  invocationId: string;
  command: ChatCommandName;
  playerId: string | null;
  responded: boolean;
  responseSource: ChatCommandResponseSource;
}

const COMMAND_PATTERN = /^!(?<name>stats|rules|report)\b\s*(?<args>.*)$/i;

/** How long a chat-triggered command waits for worker-rcon's result before it counts as pending. */
const RCON_RESULT_WAIT_MS = 2_500;

/**
 * Hands an operator RCON command to worker-rcon and reads what became of it
 * (`dispatchRconCommand` in `@squad/shared-types`): a command dropped before the game is re-sent
 * once under a derived request id, one that timed out on the socket never is. Never throws.
 *
 * @returns what the command ended up as. Use `isRconDispatchUndelivered` to tell a command the
 *   game did not take (`not_sent`, `rejected`, `enqueue_failed`) from one that was answered, may
 *   have run (`indeterminate`) or is still in flight (`pending`).
 */
export async function sendRconCommand(
  redis: RconEnqueue,
  input: { serverId: string; command: RconOperatorCommandName; args: string[]; source: string },
): Promise<RconDispatchLabel> {
  return summarizeRconDispatch(
    await dispatchRconCommand(redis, input.serverId, input, { waitMs: RCON_RESULT_WAIT_MS }),
  );
}

/** The player's EOS id, SteamID64, or in-game name — whatever AdminWarn can target. */
function warnTarget(chat: ParsedChat): string {
  return chat.eosId ?? chat.steamId64 ?? chat.playerName;
}

async function statsMessage(
  db: DatabaseClient,
  serverId: string,
  playerId: string,
): Promise<string> {
  const rows = await db
    .select({
      serverId: playerStatPeriods.serverId,
      kills: playerStatPeriods.kills,
      deaths: playerStatPeriods.deaths,
      teamkills: playerStatPeriods.teamkills,
      revives: playerStatPeriods.revives,
      matchesPlayed: playerStatPeriods.matchesPlayed,
    })
    .from(playerStatPeriods)
    .where(
      and(
        eq(playerStatPeriods.playerId, playerId),
        eq(playerStatPeriods.periodType, 'alltime'),
        or(eq(playerStatPeriods.serverId, serverId), isNull(playerStatPeriods.serverId)),
      ),
    );
  if (rows.length === 0) return 'Статистика пока не записана.';
  const row = rows.find((r) => r.serverId === serverId) ?? rows.find((r) => r.serverId === null);
  if (!row) return 'Статистика пока не записана.';
  const kd = row.deaths > 0 ? (row.kills / row.deaths).toFixed(2) : String(row.kills);
  return `Статистика: убийства ${row.kills}, смерти ${row.deaths}, K/D ${kd}, тимкиллы ${row.teamkills}, ревайвы ${row.revives}, матчи ${row.matchesPlayed}.`;
}

/**
 * Handles one chat line as a potential AUTO-4 command. Returns `null` when the
 * line is not a recognized command, when chat commands are disabled for the
 * server, or when the same player already used this command on this server
 * within `CHAT_COMMAND_COOLDOWN_SECONDS` (no invocation is recorded and no
 * RCON reply is sent in those cases); otherwise records the invocation and
 * returns its outcome.
 *
 * `playerIds` is the worker's sender cache shared with chat archiving, so a
 * command line does not repeat the identity lookups `handleChat` just ran.
 *
 * The cooldown (`chat-command:cooldown:<server>:<player>:<command>`, claimed
 * with `SET NX EX` before any database work) keeps a player repeating a
 * command from flooding worker-rcon's capped stream and the invocation table.
 */
export async function handleChatCommand(
  db: DatabaseClient,
  redis: ChatRedis | null,
  { serverId, chat, playerIds }: { serverId: string; chat: ParsedChat; playerIds?: PlayerIdCache },
): Promise<ChatCommandOutcome | null> {
  const match = COMMAND_PATTERN.exec(chat.message);
  if (!match?.groups?.name) return null;
  const command = match.groups.name.toLowerCase() as ChatCommandName;
  const args = (match.groups.args ?? '').trim();

  if (redis) {
    const cooldownKey = `chat-command:cooldown:${serverId}:${chatSenderIdentity(chat)}:${command}`;
    const claimed = await redis.set(cooldownKey, '1', 'EX', CHAT_COMMAND_COOLDOWN_SECONDS, 'NX');
    if (!claimed) return null;
  }

  const settings = await db
    .select({
      enabled: serverSettings.chatCommandsEnabled,
      rulesText: serverSettings.rulesText,
    })
    .from(serverSettings)
    .where(eq(serverSettings.serverId, serverId))
    .limit(1);
  if (settings[0]?.enabled === false) return null;
  const rulesText = settings[0]?.rulesText ?? null;

  const playerId = await resolvePlayerId(db, chat, playerIds);

  let message: string;
  switch (command) {
    case 'stats':
      message = playerId
        ? await statsMessage(db, serverId, playerId)
        : 'Статистика пока не записана.';
      break;
    case 'rules':
      message = rulesText?.trim() ? rulesText : 'Правила не настроены.';
      break;
    case 'report':
      // `!report`: REPORT-1 owns the report record (onReport path). AUTO-4 only
      // acknowledges the requester; it must not store a second report.
      message = 'Жалоба принята. Администрация уведомлена.';
      break;
  }

  let responded = false;
  let responseSource: ChatCommandResponseSource = 'none';
  if (redis) {
    const dispatched = await sendRconCommand(redis, {
      serverId,
      command: 'AdminWarn',
      args: [warnTarget(chat), toWarnMessage(message)],
      source: 'worker:log-ingest:chat-command',
    });
    // Only a reply the game can have seen counts as an answer to the player.
    if (!isRconDispatchUndelivered(dispatched)) {
      responded = true;
      responseSource = 'rcon_warn';
    }
  }

  const invocationId = uuidv7();
  await db.insert(chatCommandInvocations).values({
    id: invocationId,
    serverId,
    playerId,
    command,
    args,
    responded,
    responseSource,
  });

  return { invocationId, command, playerId, responded, responseSource };
}
