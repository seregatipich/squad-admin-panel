import type { Diag } from '@squad/diag';
import type { RconDispatchLabel } from '@squad/shared-types';

/** A protected clan (`is_tag_protected = true`, not soft-deleted) with its member set. */
export interface ProtectedClan {
  id: string;
  name: string;
  tags: string[];
  memberPlayerIds: Set<string>;
}

/** An online player as seen from an open `player_sessions` row (mode='online'). */
export interface OnlinePlayer {
  playerId: string;
  serverId: string;
  eosId: string | null;
  name: string;
  connectedAt: Date;
  hasPanelAccess: boolean;
}

export interface ClanGuardSettings {
  enabled: boolean;
  gracePeriodSeconds: number;
}

export interface LastWarn {
  createdAt: Date;
}

export interface ImpostorMatch {
  clanId: string;
  clanName: string;
  tag: string;
}

export interface RecordModerationActionInput {
  playerId: string;
  serverId: string;
  phase: 'warn' | 'kick';
  clanId: string;
  tag: string;
  matchedName: string;
  message: string;
}

/** Audit details shared by clan-tag warning and kick enforcement events. */
export interface WriteClanGuardAuditInput {
  playerId: string;
  serverId: string;
  phase: 'warn' | 'kick';
  clanId: string;
  message: string;
}

export interface SendRconCommandInput {
  serverId: string;
  command: 'AdminWarn' | 'AdminKick';
  args: string[];
}

export interface ClanGuardTickDeps {
  now?: Date;
  loadSettings(): Promise<ClanGuardSettings>;
  loadProtectedClans(): Promise<ProtectedClan[]>;
  loadOnlinePlayers(): Promise<OnlinePlayer[]>;
  findLastWarn(playerId: string, serverId: string, connectedAt: Date): Promise<LastWarn | null>;
  /** Whether a `kick` ledger row already exists for this session (since `connectedAt`). */
  hasRecordedKick(playerId: string, serverId: string, connectedAt: Date): Promise<boolean>;
  /**
   * Queues the command and reports what became of it (see `dispatchRconCommand`): a command
   * dropped before it reached the game is re-sent once inside the dispatch.
   */
  sendRconCommand(input: SendRconCommandInput): Promise<RconDispatchLabel>;
  recordModerationAction(input: RecordModerationActionInput): Promise<void>;
  writeAuditEntry(input: WriteClanGuardAuditInput): Promise<void>;
  diag: Pick<Diag, 'emit'>;
}

export interface ClanGuardTickResult {
  skipped: boolean;
  warned: number;
  kicked: number;
  errors: number;
}

const WRAPPER_PAIRS: readonly [string, string][] = [
  ['[', ']'],
  ['(', ')'],
  ['<', '>'],
  ['{', '}'],
];

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

/** Control, zero-width/format characters and combining marks: invisible padding that does not change how a name reads. */
const INVISIBLE_CHARACTERS = /[\p{Cc}\p{Cf}\p{M}]/gu;

/**
 * Folds a name or tag for comparison: compatibility decomposition (fullwidth
 * and other look-alike forms become their plain letters), then zero-width
 * characters and combining marks are dropped, so padding a tag with `U+200B`
 * or writing it in fullwidth letters does not slip past the match.
 */
function foldForTagMatch(value: string): string {
  return value.normalize('NFKD').replace(INVISIBLE_CHARACTERS, '').trim().toLowerCase();
}

/**
 * Case-insensitive PREFIX match of a clan tag against a raw (un-normalized)
 * player name. Handles both storage conventions for `clans.tags`:
 *
 * - the tag stored bare (e.g. `ABC`) matches when the name starts with it
 *   re-wrapped in `[]`/`()`/`<>`/`{}`, or with the bare tag worn as a separate
 *   leading word — followed by the end of the name or by a character that is
 *   neither a letter nor a digit (`ABC Player`, `ABC|Player`, `ABC_Player`).
 *   A name that merely begins with the same letters (`ABCdef`, `Altair` for
 *   `ALT`) does NOT match (#17);
 * - the tag stored with its own trailing symbol (e.g. `[ABC]`, `=ABC=`) is
 *   matched as a plain prefix, since that symbol already ends the tag.
 *
 * A tag that merely occurs elsewhere in the name (e.g. `Player [ABC]`) does
 * NOT match — only the start of the (trimmed) name is considered.
 *
 * Both sides are folded first (see {@link foldForTagMatch}), so zero-width
 * padding, combining marks and fullwidth look-alikes do not evade the match.
 * Letters from other scripts that merely look alike (Cyrillic `А` for Latin
 * `A`) are not unified.
 */
export function matchProtectedTag(rawName: string, tag: string): boolean {
  const name = foldForTagMatch(rawName);
  const candidate = foldForTagMatch(tag);
  if (candidate.length === 0) return false;
  if (name.startsWith(candidate)) {
    const tagEndsWithWordCharacter = WORD_CHARACTER.test(candidate.slice(-1));
    const nextCharacter = name.charAt(candidate.length);
    if (!tagEndsWithWordCharacter || !WORD_CHARACTER.test(nextCharacter)) return true;
  }
  return WRAPPER_PAIRS.some(([open, close]) => name.startsWith(`${open}${candidate}${close}`));
}

/**
 * Finds the first protected clan whose tag prefix-matches `rawName`, among
 * clans the player is NOT a member of. A clan whose tag the player is
 * entitled to wear (they are a member of it) never counts as impostor.
 */
export function findImpostorMatch(
  rawName: string,
  clans: readonly ProtectedClan[],
  playerId: string,
): ImpostorMatch | null {
  for (const clan of clans) {
    if (clan.memberPlayerIds.has(playerId)) continue;
    for (const tag of clan.tags) {
      if (matchProtectedTag(rawName, tag)) {
        return { clanId: clan.id, clanName: clan.name, tag };
      }
    }
  }
  return null;
}

function sanitizeForMessage(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/** Single-line Russian warn/kick message (must satisfy `assertSafeSingleLineText`). */
export function buildClanGuardMessage(tag: string, clanName: string): string {
  return `Тег ${sanitizeForMessage(tag)} защищён кланом ${sanitizeForMessage(clanName)}. Смените ник.`;
}

const COMPONENT = 'worker-clan-guard';

/**
 * Dispatch results after which a warn starts the grace period and a kick is recorded: the game
 * answered, or the command may have reached it. `pending` is not among them: the worker has not
 * answered within the wait, so the command is repeated next tick (a repeated warn or kick is
 * harmless).
 */
const COMMAND_DELIVERED: ReadonlySet<RconDispatchLabel> = new Set(['replied', 'indeterminate']);

export async function runClanGuardTick(deps: ClanGuardTickDeps): Promise<ClanGuardTickResult> {
  const now = deps.now ?? new Date();
  const settings = await deps.loadSettings();

  if (!settings.enabled) {
    await deps.diag.emit({
      component: COMPONENT,
      kind: 'clan_guard.skipped_disabled',
      severity: 'info',
      message: 'clan tag protection disabled by kill-switch',
      payload: {},
    });
    return { skipped: true, warned: 0, kicked: 0, errors: 0 };
  }

  const protectedClans = await deps.loadProtectedClans();
  if (protectedClans.length === 0) {
    return { skipped: false, warned: 0, kicked: 0, errors: 0 };
  }

  const online = await deps.loadOnlinePlayers();

  let warned = 0;
  let kicked = 0;
  let errors = 0;

  for (const player of online) {
    if (!player.eosId) continue;

    const impostor = findImpostorMatch(player.name, protectedClans, player.playerId);
    if (!impostor) continue;

    try {
      const lastWarn = await deps.findLastWarn(
        player.playerId,
        player.serverId,
        player.connectedAt,
      );
      const message = buildClanGuardMessage(impostor.tag, impostor.clanName);

      if (!lastWarn) {
        // The ledger row is the "already warned" marker `findLastWarn` reads and it starts the
        // grace period, so it is written only once the warn is known to have reached the game
        // (or is still in flight). A warn that never reached the game or was rejected leaves no
        // marker: the next tick sends it again, and no kick can follow for a player who was
        // never told.
        const delivery = await deps.sendRconCommand({
          serverId: player.serverId,
          command: 'AdminWarn',
          args: [player.eosId, message],
        });
        if (!COMMAND_DELIVERED.has(delivery)) {
          await deps.diag.emit({
            component: COMPONENT,
            kind: 'clan_guard.warn_undelivered',
            severity: 'warn',
            message: `clan guard warn was not delivered (${delivery}); retrying next tick`,
            payload: { playerId: player.playerId, serverId: player.serverId, delivery },
          });
          continue;
        }
        await deps.recordModerationAction({
          playerId: player.playerId,
          serverId: player.serverId,
          phase: 'warn',
          clanId: impostor.clanId,
          tag: impostor.tag,
          matchedName: player.name,
          message,
        });
        await deps.writeAuditEntry({
          playerId: player.playerId,
          serverId: player.serverId,
          phase: 'warn',
          clanId: impostor.clanId,
          message,
        });
        warned += 1;
        continue;
      }

      const elapsedSeconds = (now.getTime() - lastWarn.createdAt.getTime()) / 1000;
      if (elapsedSeconds < settings.gracePeriodSeconds) continue;

      if (player.hasPanelAccess) {
        // Admin self-lockout protection: never kick a panel-access holder,
        // only keep re-warning. No ledger row per repeat to keep the
        // moderation history readable.
        await deps.sendRconCommand({
          serverId: player.serverId,
          command: 'AdminWarn',
          args: [player.eosId, message],
        });
        warned += 1;
        continue;
      }

      const kickDelivery = await deps.sendRconCommand({
        serverId: player.serverId,
        command: 'AdminKick',
        args: [player.eosId, message],
      });
      // The kick is re-sent every tick while the session stays open, but the ledger and audit log
      // record one kick per session, and only once a kick reached the game or may have: a kick that
      // was dropped or rejected leaves no row and is sent again next tick.
      if (!COMMAND_DELIVERED.has(kickDelivery)) {
        await deps.diag.emit({
          component: COMPONENT,
          kind: 'clan_guard.kick_undelivered',
          severity: 'warn',
          message: `clan guard kick was not delivered (${kickDelivery}); retrying next tick`,
          payload: { playerId: player.playerId, serverId: player.serverId, delivery: kickDelivery },
        });
        continue;
      }
      if (await deps.hasRecordedKick(player.playerId, player.serverId, player.connectedAt)) {
        kicked += 1;
        continue;
      }
      await deps.recordModerationAction({
        playerId: player.playerId,
        serverId: player.serverId,
        phase: 'kick',
        clanId: impostor.clanId,
        tag: impostor.tag,
        matchedName: player.name,
        message,
      });
      await deps.writeAuditEntry({
        playerId: player.playerId,
        serverId: player.serverId,
        phase: 'kick',
        clanId: impostor.clanId,
        message,
      });
      kicked += 1;
    } catch (err) {
      errors += 1;
      const errorMessage = err instanceof Error ? err.message : String(err);
      await deps.diag.emit({
        component: COMPONENT,
        kind: 'clan_guard.player_failed',
        severity: 'error',
        message: `clan guard enforcement failed for player: ${errorMessage}`,
        payload: { playerId: player.playerId, serverId: player.serverId, err: errorMessage },
      });
    }
  }

  return { skipped: false, warned, kicked, errors };
}
