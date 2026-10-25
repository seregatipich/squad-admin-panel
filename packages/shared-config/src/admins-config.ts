export const BEGIN_MARKER = '//SQUAD-PANEL BEGIN';
export const END_MARKER = '//SQUAD-PANEL END';
const BEGIN_LINE = `${BEGIN_MARKER} — не редактировать вручную`;
const SEGMENT_NEWLINE = '\r\n';

export interface RoleEntry {
  name: string;
  squadPermissions: string[];
}

export interface AdminEntry {
  eosId: string;
  roleName: string;
  comment?: string | null;
}

/** A clan member with `has_priority` on an active, unexpired clan. */
export interface ClanPriorityEntry {
  eosId: string;
  clanName: string;
}

export interface SegmentInputs {
  roles: RoleEntry[];
  admins: AdminEntry[];
  clanPriority?: ClanPriorityEntry[];
}

/**
 * Name of the synthetic Admins.cfg group that carries clan-priority members. It is reserved: a
 * panel role cannot use it (see `isAdminsCfgSafeRoleName`), so the group always holds only
 * `CLAN_PRIORITY_PERMISSION`.
 */
export const CLAN_PRIORITY_GROUP_NAME = 'ClanPriority';
/** The one Squad permission the synthetic clan-priority group carries. */
export const CLAN_PRIORITY_PERMISSION = 'reserve';

/**
 * Characters that end a line in Admins.cfg or in an editor: every Unicode control character (C0,
 * DEL, C1 — which covers CR, LF, TAB and NEL) plus the Unicode line and paragraph separators
 * U+2028/U+2029.
 */
const LINE_BREAKING_CHARACTERS = /[\p{Cc}\u2028\u2029]/u;
const LINE_BREAKING_RUNS = /[\p{Cc}\u2028\u2029]+/gu;
/**
 * Squad parses `Group=<name>:<perm>,<perm>` and `Admin=<id>:<name>`, and `//` starts a comment (and
 * both managed-segment markers), so a group name must not contain `:`, `,` or `/`.
 */
const ROLE_NAME_SYNTAX_CHARACTERS = /[:,/]/;
const SLASH_RUNS = /\/{2,}/g;

/**
 * Whether a panel role name can be written verbatim as an Admins.cfg group name (`Group=<name>:…`,
 * `Admin=<id>:<name>`) without changing the file's structure. Letters of any script, digits,
 * spaces, `-` and `_` are fine; a blank name, any control or line-separator character, `:`, `,` and
 * `/` are not. `ClanPriority` (compared case-insensitively, ignoring surrounding whitespace) is
 * reserved for the synthetic clan-priority group: a role with that name would replace the group
 * and hand its permissions to every clan-priority member.
 *
 * @param name - The role name as stored in `roles.name`.
 * @returns `true` when the name is safe to emit into the managed segment.
 */
export function isAdminsCfgSafeRoleName(name: string): boolean {
  return (
    name.trim().length > 0 &&
    !LINE_BREAKING_CHARACTERS.test(name) &&
    !ROLE_NAME_SYNTAX_CHARACTERS.test(name) &&
    name.trim().toLowerCase() !== CLAN_PRIORITY_GROUP_NAME.toLowerCase()
  );
}

/**
 * Whether free text (an assignment comment, a clan name) stays on one line when written into
 * Admins.cfg: it contains no control character and no Unicode line/paragraph separator. Used by the
 * API to reject such input up front; the generator additionally flattens it (see
 * `buildManagedSegmentBody`).
 *
 * @param text - The user-supplied text.
 * @returns `true` when the text contains no line-breaking character.
 */
export function isAdminsCfgSingleLineText(text: string): boolean {
  return !LINE_BREAKING_CHARACTERS.test(text);
}

/**
 * Make free text safe for the trailing `// …` comment of an Admin= line: every run of line-breaking
 * characters becomes one space, and every run of slashes collapses to one so neither `//SQUAD-PANEL
 * BEGIN` nor `//SQUAD-PANEL END` can appear inside the segment and cut it short on the next sync.
 */
function toAdminsCfgCommentText(text: string): string {
  return text.replace(LINE_BREAKING_RUNS, ' ').replace(SLASH_RUNS, '/').trim();
}

/**
 * The byte-producing part of the managed segment: everything that is written into Admins.cfg,
 * without the sha256 idempotency hash (which needs `node:crypto` and is therefore layered on top in
 * a Node-only consumer). This function is intentionally free of Node built-ins so the web panel can
 * render a byte-identical preview from the exact same code the config-sync worker uses to write the
 * file.
 */
export interface ManagedSegmentBody {
  body: string;
  groupsCount: number;
  adminsCount: number;
}

/**
 * Build the body of the //SQUAD-PANEL BEGIN/END managed segment from a snapshot of the DB. Only
 * roles with at least one Squad permission emit a Group= line.
 */
export function buildManagedSegmentBody(inputs: SegmentInputs): ManagedSegmentBody {
  const rolesWithPerms = inputs.roles
    .filter((r) => r.squadPermissions.length > 0 && isAdminsCfgSafeRoleName(r.name))
    .map((r) => ({ ...r, squadPermissions: [...r.squadPermissions].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const validRoleNames = new Set(rolesWithPerms.map((r) => r.name));
  const admins = inputs.admins
    .filter((a) => validRoleNames.has(a.roleName))
    .sort((a, b) => {
      const r = a.roleName.localeCompare(b.roleName);
      if (r !== 0) return r;
      return a.eosId.localeCompare(b.eosId);
    });

  const clanPriority = inputs.clanPriority ?? [];
  const emitClanPriorityGroup = clanPriority.length > 0;
  const clanAdmins = [...clanPriority].sort((a, b) => a.eosId.localeCompare(b.eosId));

  const totalGroups = rolesWithPerms.length + (emitClanPriorityGroup ? 1 : 0);
  const totalAdmins = admins.length + clanAdmins.length;

  const lines: string[] = [BEGIN_LINE];
  for (const role of rolesWithPerms) {
    lines.push(`Group=${role.name}:${role.squadPermissions.join(',')}`);
  }
  if (emitClanPriorityGroup) {
    lines.push(`Group=${CLAN_PRIORITY_GROUP_NAME}:${CLAN_PRIORITY_PERMISSION}`);
  }
  if (totalGroups > 0 && totalAdmins > 0) lines.push('');
  for (const admin of admins) {
    const base = `Admin=${admin.eosId}:${admin.roleName}`;
    const comment = admin.comment ? toAdminsCfgCommentText(admin.comment) : '';
    lines.push(comment ? `${base} // ${comment}` : base);
  }
  for (const entry of clanAdmins) {
    const clanName = toAdminsCfgCommentText(entry.clanName);
    lines.push(`Admin=${entry.eosId}:${CLAN_PRIORITY_GROUP_NAME} // clan:${clanName}`);
  }
  lines.push(END_MARKER);

  return {
    body: lines.join(SEGMENT_NEWLINE),
    groupsCount: totalGroups,
    adminsCount: totalAdmins,
  };
}

/** Locate the existing managed segment in a file's content. */
export function findManagedSegment(content: string): {
  segment: string;
  start: number;
  end: number;
} | null {
  const beginIdx = content.indexOf(BEGIN_MARKER);
  if (beginIdx < 0) return null;
  const endIdx = content.indexOf(END_MARKER, beginIdx);
  const tail = endIdx < 0 ? content.length : endIdx + END_MARKER.length;
  return { segment: content.slice(beginIdx, tail), start: beginIdx, end: tail };
}

/**
 * Splice a freshly generated segment into the file. Behaviour:
 *   - if existing markers found: replace what's between them (inclusive)
 *   - else if file empty: just emit the segment + trailing CRLF
 *   - else: prepend a new segment + blank line + the existing content,
 *           preserving outside-marker content untouched.
 *
 * CRLF preservation: the function does NOT touch line endings outside the
 * segment. The segment itself is always emitted with \r\n separators
 * (Squad runs on Windows-style endings even on Linux).
 */
export function spliceManagedSegment(originalContent: string, newSegmentBody: string): string {
  const located = findManagedSegment(originalContent);
  if (located) {
    return (
      originalContent.slice(0, located.start) + newSegmentBody + originalContent.slice(located.end)
    );
  }
  if (originalContent.length === 0) {
    return `${newSegmentBody}${SEGMENT_NEWLINE}`;
  }
  return `${newSegmentBody}${SEGMENT_NEWLINE}${SEGMENT_NEWLINE}${originalContent}`;
}

/** A `Group=<name>:<permission>,<permission>` line outside the managed segment. */
export interface AdminsCfgGroupLine {
  name: string;
  permissions: string[];
  /** The `//` trailer, trimmed, or null. */
  comment: string | null;
}

/** An `Admin=<id>:<group>` line outside the managed segment. */
export interface AdminsCfgAdminLine {
  /** SteamID64, or EOS id lower-cased so ids compare with `===`. */
  id: string;
  idKind: 'steam' | 'eos';
  group: string;
  /** The `//` trailer, trimmed, or null. */
  comment: string | null;
}

/** What {@link parseAdminsCfgOutsideSegment} found, in file order. */
export interface AdminsCfgOutsideEntries {
  groups: AdminsCfgGroupLine[];
  admins: AdminsCfgAdminLine[];
}

const ADMIN_ID = /^(?:\d{17}|[0-9A-Fa-f]{32})$/;

/**
 * Reads the `Group=` and `Admin=` entries of an `Admins.cfg` that are not the panel's: everything
 * outside the `//SQUAD-PANEL BEGIN` / `END` segment ({@link findManagedSegment}; an unterminated
 * segment runs to the end of the file, as config-sync treats it). Entries are written by hand, by
 * another tool or by the game's host; the panel only observes them.
 *
 * Lines that are blank, comments (`//`), not `Group=` / `Admin=`, or malformed (a group without a
 * name, an admin whose id is neither a SteamID64 nor a 32-hex EOS id, or without a group) are
 * skipped. Keywords are matched case-sensitively, as the panel writes them; whether the game also
 * accepts other spellings was not measured.
 *
 * @param content - The whole file.
 * @returns The groups and admins outside the segment in file order; duplicates are kept.
 */
export function parseAdminsCfgOutsideSegment(content: string): AdminsCfgOutsideEntries {
  const located = findManagedSegment(content);
  const outside = located ? content.slice(0, located.start) + content.slice(located.end) : content;
  const groups: AdminsCfgGroupLine[] = [];
  const admins: AdminsCfgAdminLine[] = [];

  for (const rawLine of outside.split(/\r\n|\n/)) {
    const commentStart = rawLine.indexOf('//');
    const code = (commentStart < 0 ? rawLine : rawLine.slice(0, commentStart)).trim();
    const comment = commentStart < 0 ? null : rawLine.slice(commentStart + 2).trim() || null;
    const separator = code.indexOf('=');
    if (separator < 0) continue;
    const keyword = code.slice(0, separator);
    const value = code.slice(separator + 1);
    const colon = value.indexOf(':');
    if (colon < 0) continue;
    const head = value.slice(0, colon).trim();
    const tail = value.slice(colon + 1).trim();

    if (keyword === 'Group' && head !== '') {
      const permissions = tail
        .split(',')
        .map((permission) => permission.trim())
        .filter((permission) => permission !== '');
      groups.push({ name: head, permissions, comment });
    } else if (keyword === 'Admin' && ADMIN_ID.test(head) && tail !== '') {
      admins.push({
        id: head.toLowerCase(),
        idKind: head.length === 17 ? 'steam' : 'eos',
        group: tail,
        comment,
      });
    }
  }
  return { groups, admins };
}
