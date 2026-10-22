/**
 * The one grammar of a Squad `Bans.cfg`-format line, shared by every module that reads or writes ban
 * lists: the unban surgery (`apps/api/src/lib/bans-cfg.ts`), the public ban list publisher
 * (`apps/api/src/lib/banlist-publish.ts`) and the ban-sync `squad_bans_cfg` adapter
 * (`apps/workers/src/ban-sync/adapters/squad-bans-cfg.ts`). A guard test fails when a second
 * `Banned:` matcher appears elsewhere.
 *
 * Line shapes the game and hand edits produce:
 *
 * - `<admin or N/A> Banned:<id>:<unix-expiry> //<reason>` (written by `AdminBan`; the panel bans by
 *   EOS id first, so `<id>` is often a 32-hex EOS id),
 * - `Banned:<id>:<unix-expiry>` without prefix or comment,
 * - the bare form `<id>:<unix-expiry> //<reason>` documented in the shipped `RemoteBanListHosts.cfg`.
 *
 * Expiry `0` means permanent. A `//` starts the comment: the id and expiry are read only from the
 * text before it, so a ban reason that holds an id-shaped token (`//alt of <id>:5`) is never a ban.
 */

/** Which identifier a ban line carries: a 17-digit SteamID64 or a 32-hex EOS id. */
export type BanLineIdKind = 'steam' | 'eos';

/** A parsed `Bans.cfg` ban line. */
export interface ParsedBanLine {
  /** Whether {@link id} is a SteamID64 or an EOS id. */
  idKind: BanLineIdKind;
  /** The banned identifier; EOS ids are lower-cased so ids compare with `===`. */
  id: string;
  /** Unix expiry in seconds; `0` is a permanent ban. */
  expiryUnix: number;
  /** Raw text before the ban token (admin name, `N/A`, brackets), trimmed. */
  prefix: string;
  /** The admin who issued the ban, or null for no prefix / `N/A`. */
  adminName: string | null;
  /** The `//` trailer (the ban reason), trimmed, or null. */
  comment: string | null;
}

// Optional prefix, optional "Banned:", the id (not glued to other alphanumerics) and ":<unix>". It is
// matched against the text before the `//` trailer only, so an id-shaped token in a ban reason is
// never read as a ban.
const BAN_LINE_PATTERN =
  /^(?<prefix>.*?)(?:Banned:)?(?<id>(?<![0-9A-Za-z])(?:\d{17}|[0-9A-Fa-f]{32})(?![0-9A-Za-z])):(?<expiry>\d+)\s*$/;

function adminNameOf(prefix: string): string | null {
  const bracketed = prefix.match(/^[[(](.+)[\])]$/);
  const name = (bracketed?.[1] ?? prefix).trim();
  if (name === '' || name.toUpperCase() === 'N/A') return null;
  return name;
}

/**
 * Parses one `Bans.cfg` line.
 *
 * @param line - A single line without its line terminator.
 * @returns The parsed ban, or null for blank lines, `//` and `#` comment lines and anything that is
 *   not a ban line.
 */
export function parseBanLine(line: string): ParsedBanLine | null {
  const trimmed = line.trim();
  if (trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('#')) return null;

  const commentStart = trimmed.indexOf('//');
  const body = commentStart === -1 ? trimmed : trimmed.slice(0, commentStart);
  const comment = commentStart === -1 ? '' : trimmed.slice(commentStart + 2).trim();

  const match = body.match(BAN_LINE_PATTERN);
  if (!match) return null;
  // `prefix`, `id` and `expiry` take part in every match.
  const groups = match.groups as { prefix: string; id: string; expiry: string };

  const expiryUnix = Number(groups.expiry);
  if (!Number.isSafeInteger(expiryUnix)) return null;

  const prefix = groups.prefix.trim();
  return {
    idKind: groups.id.length === 17 ? 'steam' : 'eos',
    id: groups.id.toLowerCase(),
    expiryUnix,
    prefix,
    adminName: adminNameOf(prefix),
    comment: comment || null,
  };
}

/** The last unix second whose date still has a four-digit year (9999-12-31T23:59:59Z). */
const MAX_REPRESENTABLE_EXPIRY_UNIX = 253_402_300_799;

/**
 * Turns the unix expiry of a ban line into a date. `parseBanLine` accepts any safe integer, but a
 * `Date` holds only about 8.64e12 seconds and an ISO string only four-digit years, so an expiry past
 * the year 9999 (a hand edit or another tool writing a far-future sentinel) cannot become a date.
 * The game never lets such a ban expire, so it is read as permanent, like expiry `0`.
 *
 * @param expiryUnix - The expiry of the line in unix seconds.
 * @returns The expiry date, or null for a permanent ban (`0`) and for an expiry no date can hold.
 */
export function banLineExpiryDate(expiryUnix: number): Date | null {
  if (expiryUnix === 0 || expiryUnix > MAX_REPRESENTABLE_EXPIRY_UNIX) return null;
  return new Date(expiryUnix * 1000);
}

/** Input of {@link formatBanLine}. */
export interface BanLineInput {
  /** The SteamID64 or EOS id to ban. */
  id: string;
  /** Unix expiry in seconds; `0` for a permanent ban. */
  expiryUnix: number;
  /** Optional reason, written as a `// ` trailer; line breaks are collapsed. */
  reason?: string | null;
}

/**
 * Formats one `Banned:<id>:<unix-expiry>` line (no prefix), the shape {@link parseBanLine} reads
 * back unchanged.
 *
 * @param input - The identifier, expiry and optional reason.
 * @returns The line without a terminator.
 */
export function formatBanLine(input: BanLineInput): string {
  const line = `Banned:${input.id}:${input.expiryUnix}`;
  const reason = (input.reason ?? '').replace(/[\r\n]+/g, ' ').trim();
  return reason === '' ? line : `${line} // ${reason}`;
}
