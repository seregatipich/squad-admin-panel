import { BAN_LENGTH_PATTERN, parseBanLengthToExpiry } from '@squad/shared-config';

/**
 * Ban lines of the game log, both read from a Squad v10.6.2 server on 2026-10-17 (issue #196; the
 * ids and the name in the fixtures are replaced):
 *
 * - `LogSquad: ADMIN COMMAND: N/A Banned player 3. [Online IDs= EOS: <eos> steam: <steam>] <name> for interval 4m from RCON`
 *   is written when `AdminBan` runs. `N/A` and `RCON` are what an RCON ban prints; the admin label
 *   and the source of a ban made by an in-game admin were not captured, so both accept any text.
 * - `LogGameMode: Unable to PreLogin Player <eos> due to Unable to join, banned from server., remove from PendingPlayers map if they are already in it`
 *   is written for every connection the game refuses because of a ban (local `Bans.cfg` or a remote
 *   list), followed by the redundant `LogNet: PreLogin failure: Unable to join, banned from server.`,
 *   which is not read.
 *
 * Both rules work on the `message` of a parsed line; the caller checks the category.
 */

/** A ban reported by the game's `ADMIN COMMAND` line. */
export interface ObservedBan {
  steamId64: string;
  eosId: string;
  name: string;
  adminLabel: string;
  source: string;
  interval: string;
  /** Log time plus `interval`; `null` for a permanent ban or an interval the grammar does not know. */
  expiresAt: Date | null;
}

type AdminBanFields = Record<
  'adminLabel' | 'eosId' | 'steamId64' | 'name' | 'interval' | 'source',
  string
>;

const ADMIN_BAN =
  /^ADMIN COMMAND: (?<adminLabel>.+?) Banned player \d+\. \[Online IDs= EOS: (?<eosId>[0-9a-f]{32}) steam: (?<steamId64>\d{17})\] (?<name>.+) for interval (?<interval>\S+) from (?<source>\S+)$/;

const PRELOGIN_BANNED =
  /^Unable to PreLogin Player ([0-9a-f]{32}) due to Unable to join, banned from server\./;

/** Longest name, admin label and source kept; Squad names are far shorter. */
const MAX_TEXT_CHARS = 128;

/**
 * Reads an `ADMIN COMMAND: ... Banned player ...` line.
 *
 * The player name is the text up to the last ` for interval <length> from <source>`, so a name that
 * contains those words does not shift the fields.
 *
 * @param message - message of a `LogSquad` line (prefix and verbosity already removed)
 * @param ts - time of the line, the base of `expiresAt`
 * @returns the ban, or `null` when the message is not an `AdminBan` line (a kick, a warning, a ban
 *   line without both platform ids)
 */
export function parseAdminBan(message: string, ts: Date): ObservedBan | null {
  const fields = ADMIN_BAN.exec(message)?.groups as AdminBanFields | undefined;
  if (!fields) return null;
  return {
    steamId64: fields.steamId64,
    eosId: fields.eosId,
    name: fields.name.slice(0, MAX_TEXT_CHARS),
    adminLabel: fields.adminLabel.slice(0, MAX_TEXT_CHARS),
    source: fields.source.slice(0, MAX_TEXT_CHARS),
    interval: fields.interval,
    expiresAt: BAN_LENGTH_PATTERN.test(fields.interval)
      ? parseBanLengthToExpiry(fields.interval, ts)
      : null,
  };
}

/**
 * Reads the line the game writes when it refuses a connection because the player is banned.
 *
 * @param message - message of a `LogGameMode` line (prefix and verbosity already removed)
 * @returns the EOS id of the refused player, or `null` for any other line, including a refusal for
 *   another reason
 */
export function parseBannedPreLogin(message: string): string | null {
  return PRELOGIN_BANNED.exec(message)?.[1] ?? null;
}
