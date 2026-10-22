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
 * Expiry `0` means permanent. A `//` starts the comment, but where it starts depends on the shape:
 *
 * - A line whose text before the first `//` is a ban (`Banned:<id>:<expiry>`, with or without
 *   prefix, or the bare form) is read from that text only, so a ban reason that holds an id-shaped
 *   token (`//alt of <id>:5`) is never a ban.
 * - Otherwise the first `Banned:` on the line is the ban token and must be followed by the id and
 *   expiry. This keeps a `//` inside the admin name (`Tim//Admin Banned:<id>:0 //cheat`, a URL clan
 *   tag) readable, because the game writes the name as typed. The `//` of the reason is the first one
 *   after the expiry. The cost is one ambiguity: `Tim //alt Banned:<id>:5` cannot be told from an
 *   admin name that contains `//`, and reads as a ban of `<id>`.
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

const BAN_TOKEN = 'Banned:';

// Optional prefix, optional "Banned:", the id (not glued to other alphanumerics) and ":<unix>". It is
// matched against the text before the first `//` only, so an id-shaped token in a ban reason is
// never read as a ban.
const BAN_LINE_PATTERN =
  /^(?<prefix>.*?)(?:Banned:)?(?<id>(?<![0-9A-Za-z])(?:\d{17}|[0-9A-Fa-f]{32})(?![0-9A-Za-z])):(?<expiry>\d+)\s*$/;

// What follows the first "Banned:" of a line whose prefix holds a `//`: the id, ":<unix>" and the
// optional `//` reason, which starts only after the expiry.
const BAN_TOKEN_TAIL_PATTERN =
  /^(?<id>(?<![0-9A-Za-z])(?:\d{17}|[0-9A-Fa-f]{32})(?![0-9A-Za-z])):(?<expiry>\d+)\s*(?:\/\/(?<comment>.*))?$/;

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
  const match = body.match(BAN_LINE_PATTERN);
  if (match) {
    // `prefix`, `id` and `expiry` take part in every match.
    const groups = match.groups as { prefix: string; id: string; expiry: string };
    const comment = commentStart === -1 ? '' : trimmed.slice(commentStart + 2).trim();
    return toParsedBanLine(groups.prefix, groups.id, groups.expiry, comment);
  }
  return parseBanTokenBehindSlashes(trimmed, commentStart);
}

/**
 * Reads a line whose admin name holds a `//`: the first `Banned:` is the ban token, and only a
 * `//` before it can belong to the name.
 */
function parseBanTokenBehindSlashes(trimmed: string, commentStart: number): ParsedBanLine | null {
  const tokenStart = trimmed.indexOf(BAN_TOKEN);
  if (commentStart === -1 || tokenStart < commentStart) return null;

  const tail = trimmed.slice(tokenStart + BAN_TOKEN.length).match(BAN_TOKEN_TAIL_PATTERN);
  if (!tail) return null;
  // `id` and `expiry` take part in every match; `comment` only when a reason follows.
  const groups = tail.groups as { id: string; expiry: string; comment?: string };
  return toParsedBanLine(
    trimmed.slice(0, tokenStart),
    groups.id,
    groups.expiry,
    (groups.comment ?? '').trim(),
  );
}

function toParsedBanLine(
  rawPrefix: string,
  id: string,
  expiry: string,
  comment: string,
): ParsedBanLine | null {
  const expiryUnix = Number(expiry);
  if (!Number.isSafeInteger(expiryUnix)) return null;

  const prefix = rawPrefix.trim();
  return {
    idKind: id.length === 17 ? 'steam' : 'eos',
    id: id.toLowerCase(),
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
