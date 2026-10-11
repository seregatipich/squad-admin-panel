export const BANNED_NAME_MATCH_TYPES = ['exact', 'substring', 'regex'] as const;
export type BannedNameMatchType = (typeof BANNED_NAME_MATCH_TYPES)[number];

export const BANNED_NAME_ACTIONS = ['kick', 'alert'] as const;
export type BannedNameAction = (typeof BANNED_NAME_ACTIONS)[number];

export const BANNED_NAME_PATTERN_MAX = 256;

/**
 * Longest nickname `GET /api/v1/banned-names/check` accepts: twice Steam's
 * 32-character persona-name limit, so no real player name is refused while
 * the player-controlled input every regex rule runs against stays bounded.
 */
export const BANNED_NAME_NICK_MAX = 64;

const MATCH_TYPE_SET: ReadonlySet<string> = new Set(BANNED_NAME_MATCH_TYPES);
const ACTION_SET: ReadonlySet<string> = new Set(BANNED_NAME_ACTIONS);

export function isBannedNameMatchType(x: string): x is BannedNameMatchType {
  return MATCH_TYPE_SET.has(x);
}

export function isBannedNameAction(x: string): x is BannedNameAction {
  return ACTION_SET.has(x);
}

const KICK_MESSAGE_MAX_CHARS = 280;
const KICK_REASON_MAX_CHARS = 120;

function sanitizeKickReasonText(reason: string | null): string {
  if (!reason) return '';
  return reason
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, KICK_REASON_MAX_CHARS);
}

/**
 * RU+EN kick message shown to a player kicked by a banned-name rule,
 * interpolating the rule's reason. Shared by worker-log-ingest (rule
 * enforcement) and the API's "бан по нику" bulk subject (immediate kick), so
 * the player-facing text cannot drift between the two paths. Not an
 * admin-editable template: the panel has no settings KV for copy.
 */
export function buildBannedNameKickMessage(reason: string | null): string {
  const clean = sanitizeKickReasonText(reason);
  const ru = clean ? `Вы кикнуты: запрещённый ник (${clean})` : 'Вы кикнуты: запрещённый ник';
  const en = clean ? `Kicked: banned nickname (${clean})` : 'Kicked: banned nickname';
  return `${ru} / ${en}`.slice(0, KICK_MESSAGE_MAX_CHARS);
}

export type BannedNameValidation = { ok: true } | { ok: false; error: string };

export function validateBannedNamePattern(
  pattern: string,
  matchType: BannedNameMatchType,
): BannedNameValidation {
  if (pattern.length === 0) {
    return { ok: false, error: 'pattern_empty' };
  }
  if (pattern.length > BANNED_NAME_PATTERN_MAX) {
    return { ok: false, error: `pattern_too_long: max ${BANNED_NAME_PATTERN_MAX} characters` };
  }
  if (matchType === 'regex') {
    try {
      compileRegexPreferringUnicode(pattern);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    if (!isSafeBannedNameRegex(pattern)) {
      return { ok: false, error: 'pattern_unsafe_regex' };
    }
  }
  return { ok: true };
}

/**
 * Most repeating quantifiers (`*`, `+`, `{n,}`, `{n,m}` with `m > 1`) whose
 * atoms can match a common character that one rule may hold. Each one
 * multiplies the backtracking a failed match can do by up to the nickname
 * length: on a {@link BANNED_NAME_NICK_MAX}-character nickname four
 * overlapping `a*` cost ~100 ms and five ~10 s, three stay in single-digit
 * milliseconds.
 */
const MAX_OVERLAPPING_REPEATS = 3;

/**
 * Budget for `5 × overlapping repeats + choice points`, where a choice point
 * is an optional atom (`?`, `{0,1}`) or a group (or the whole pattern) with
 * an alternation `|`. Choice points in sequence double the backtracking each
 * (`(?:a|aa)` × 20 took 2.3 s, `a?` × 24 about 0.1 s on 64 characters); a
 * repeat counts as five because 2⁵ ≈ the per-repeat factor on a 64-character
 * nickname. Every shape at the budget measured below ~100 ms.
 */
const MAX_BACKTRACKING_SCORE = 15;
const REPEAT_SCORE_WEIGHT = 5;

/** Largest class range (`[a-z]`) enumerated for the overlap test; wider ranges count as "any character". */
const MAX_ENUMERATED_CLASS_RANGE = 256;

/**
 * Coarse, case-folded set of the characters one atom can match, used only to
 * decide whether two repeated atoms can compete for the same input. `'any'`
 * stands for "too broad to enumerate" (`.`, `\w`, a negated class, a group…),
 * which overlaps every non-empty set; anchors match no character.
 */
type AtomChars = ReadonlySet<string> | 'any';

const DIGIT_CHARS: ReadonlySet<string> = new Set('0123456789');
const NO_CHARS: ReadonlySet<string> = new Set();

function atomCharsOverlap(a: AtomChars, b: AtomChars): boolean {
  if (a === 'any') return b === 'any' || b.size > 0;
  if (b === 'any') return a.size > 0;
  for (const ch of a) if (b.has(ch)) return true;
  return false;
}

/** Characters matched by the escape `\<letter>` inside or outside a class. */
function escapeChars(letter: string): AtomChars {
  if (letter === 'd') return DIGIT_CHARS;
  // `\w`, `\s`, `\p{…}`, `\x41`, `\u0430`, `\cA`… — conservatively "any".
  if (/[A-Za-z0-9]/.test(letter)) return 'any';
  return new Set([letter.toLowerCase()]);
}

/** Characters matched by the class whose body is `pattern[start, end)` (between `[` and `]`). */
function classChars(pattern: string, start: number, end: number): AtomChars {
  if (pattern[start] === '^') return 'any';
  const chars = new Set<string>();
  let index = start;
  while (index < end) {
    let member: AtomChars;
    let memberEnd: number;
    if (pattern[index] === '\\') {
      member = escapeChars(pattern.charAt(index + 1));
      memberEnd = index + 2;
    } else {
      member = new Set([(pattern[index] as string).toLowerCase()]);
      memberEnd = index + 1;
    }
    if (pattern[memberEnd] === '-' && memberEnd + 1 < end) {
      const rangeEndEscaped = pattern[memberEnd + 1] === '\\';
      const from = pattern.codePointAt(index) as number;
      const to = pattern.codePointAt(memberEnd + 1) as number;
      if (pattern[index] === '\\' || rangeEndEscaped || to - from > MAX_ENUMERATED_CLASS_RANGE) {
        return 'any';
      }
      for (let code = from; code <= to; code += 1) {
        chars.add(String.fromCodePoint(code).toLowerCase());
      }
      index = memberEnd + 2;
      continue;
    }
    if (member === 'any') return 'any';
    for (const ch of member) chars.add(ch);
    index = memberEnd;
  }
  return chars;
}

interface RegexGroupFrame {
  /** The group's body contains a quantified atom (`?`, `*`, `+` or `{…}`). */
  quantified: boolean;
  /** The group's body, or a group nested in it, contains an alternation `|`. */
  alternates: boolean;
  /** The group's own body (not a nested group) contains an alternation `|`. */
  branches: boolean;
}

/**
 * Reads the quantifier starting at `pattern[index]`, if any.
 *
 * @returns The index just past it (including a lazy `?`), whether it may
 *   repeat the atom more than once, and whether it only makes the atom
 *   optional (`?`, `{0,1}`); `null` when no quantifier starts there.
 */
function readQuantifier(
  pattern: string,
  index: number,
): { end: number; repeats: boolean; optional: boolean } | null {
  const ch = pattern[index];
  let end: number;
  let min: number;
  let max: number;
  if (ch === '*' || ch === '+') {
    end = index + 1;
    min = ch === '*' ? 0 : 1;
    max = Infinity;
  } else if (ch === '?') {
    end = index + 1;
    min = 0;
    max = 1;
  } else if (ch === '{') {
    const bounds = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(index));
    if (!bounds) return null;
    end = index + bounds[0].length;
    min = Number(bounds[1]);
    max = bounds[2] === undefined ? min : bounds[3] ? Number(bounds[3]) : Infinity;
  } else {
    return null;
  }
  if (pattern[end] === '?') end += 1;
  return { end, repeats: max > 1, optional: min === 0 && max === 1 };
}

/**
 * Index just past the escape that starts at `pattern[index]` (a `\`). Escapes
 * longer than two characters are read whole so a quantifier after them is
 * attributed to the right atom: `\xHH`, `\uHHHH`, `\cX` and the property
 * escapes `\p{Name}` / `\P{Name}` (a brace body without digits is never a
 * quantifier, so both the `u` and the legacy reading agree on it).
 */
function escapeEnd(pattern: string, index: number): number {
  const rest = pattern.slice(index + 1);
  const long =
    /^x[0-9A-Fa-f]{2}/.exec(rest) ??
    /^u[0-9A-Fa-f]{4}/.exec(rest) ??
    /^c[A-Za-z]/.exec(rest) ??
    /^[pP]\{[A-Za-z_=]+\}/.exec(rest);
  return index + 1 + (long ? long[0].length : 1);
}

/**
 * Conservative ReDoS screen for banned-name regex rules (audit #115).
 *
 * A rule runs synchronously on the API event loop (`/banned-names/check`) and
 * in log-ingest against a nickname the player chooses, so a pattern that can
 * backtrack exponentially — or polynomially with a high degree — stalls the
 * whole process. This refuses the shapes that cause it:
 *
 * - a group repeated more than once whose body itself contains a quantifier
 *   (`(a+)+`, `(\w+\s?)*`, `(a?){20}`, `((ab)+c)*`) — nested repetition;
 * - a group repeated more than once whose body contains an alternation
 *   (`(a|aa)+`) — overlapping alternatives cannot be told apart statically,
 *   so every repeated alternation is refused;
 * - backreferences (`\1`, `\k<name>`), which defeat any linear bound;
 * - more than {@link MAX_OVERLAPPING_REPEATS} repeated atoms that can match a
 *   common character (`a*a*a*a*b`, `.*.*.*.*x`) — flat chains need no group;
 * - too many choice points for the remaining budget
 *   ({@link MAX_BACKTRACKING_SCORE}): long runs of optional atoms
 *   (`a?a?…a?aa…a`) or of alternation groups (`(?:a|aa)(?:a|aa)…`).
 *
 * Repeats of disjoint atoms (`n+[i1!]+g+[e3]+r+`) cost nothing extra and are
 * not counted. Remaining worst cases are bounded by {@link BANNED_NAME_NICK_MAX}.
 *
 * @param pattern - A pattern that already compiles with `new RegExp`.
 * @returns `false` when the pattern has one of the shapes above.
 */
export function isSafeBannedNameRegex(pattern: string): boolean {
  const stack: RegexGroupFrame[] = [{ quantified: false, alternates: false, branches: false }];
  const repeatedAtoms: AtomChars[] = [];
  let choicePoints = 0;
  let index = 0;
  while (index < pattern.length) {
    const ch = pattern[index];
    const top = stack[stack.length - 1] as RegexGroupFrame;
    if (ch === '|') {
      top.alternates = true;
      top.branches = true;
      index += 1;
      continue;
    }
    if (ch === '(') {
      stack.push({ quantified: false, alternates: false, branches: false });
      index += 1;
      const prefix = /^\?(?::|=|!|<=|<!|<[A-Za-z_$][\w$]*>)/.exec(pattern.slice(index));
      if (prefix) index += prefix[0].length;
      continue;
    }
    let atomEnd: number;
    let chars: AtomChars;
    let group: RegexGroupFrame | null = null;
    if (ch === ')') {
      if (stack.length === 1) return false; // unbalanced ')'
      group = stack.pop() as RegexGroupFrame;
      if (group.branches) choicePoints += 1;
      atomEnd = index + 1;
      chars = 'any';
    } else if (ch === '\\') {
      const next = pattern[index + 1] ?? '';
      if (/[1-9]/.test(next) || (next === 'k' && pattern[index + 2] === '<')) return false;
      atomEnd = escapeEnd(pattern, index);
      chars = escapeChars(next);
    } else if (ch === '[') {
      let classEnd = index + 1;
      if (pattern[classEnd] === '^') classEnd += 1;
      while (classEnd < pattern.length && pattern[classEnd] !== ']') {
        classEnd += pattern[classEnd] === '\\' ? 2 : 1;
      }
      chars = classChars(pattern, index + 1, classEnd);
      atomEnd = classEnd + 1;
    } else {
      atomEnd = index + 1;
      const literal = ch as string;
      chars =
        literal === '^' || literal === '$'
          ? NO_CHARS
          : literal === '.'
            ? 'any'
            : new Set([literal.toLowerCase()]);
    }
    const parent = stack[stack.length - 1] as RegexGroupFrame;
    if (group) {
      parent.quantified ||= group.quantified;
      parent.alternates ||= group.alternates;
    }
    const quantifier = readQuantifier(pattern, atomEnd);
    if (quantifier) {
      if (group && quantifier.repeats && (group.quantified || group.alternates)) return false;
      parent.quantified = true;
      if (quantifier.repeats) repeatedAtoms.push(chars);
      if (quantifier.optional) choicePoints += 1;
      index = quantifier.end;
    } else {
      index = atomEnd;
    }
  }
  if (stack.length !== 1) return false;
  if ((stack[0] as RegexGroupFrame).branches) choicePoints += 1;
  const overlappingRepeats = repeatedAtoms.filter((chars, i) =>
    repeatedAtoms.some((other, j) => j !== i && atomCharsOverlap(chars, other)),
  ).length;
  return (
    overlappingRepeats <= MAX_OVERLAPPING_REPEATS &&
    REPEAT_SCORE_WEIGHT * overlappingRepeats + choicePoints <= MAX_BACKTRACKING_SCORE
  );
}

/**
 * Compiles `pattern` case-insensitively, with the `u` flag when the pattern
 * is valid in Unicode mode — so `\p{Script=Cyrillic}`, `\u{1F600}` and astral
 * characters behave as an operator expects — and in legacy mode otherwise, so
 * rules stored before the `u` flag was used (e.g. with an identity escape
 * such as `\-` outside a class) keep matching exactly as before.
 *
 * @throws SyntaxError when the pattern is invalid in both modes.
 */
function compileRegexPreferringUnicode(pattern: string): RegExp {
  try {
    return new RegExp(pattern, 'iu');
  } catch {
    return new RegExp(pattern, 'i');
  }
}

/**
 * Compiles a banned-name regex rule the way every matcher must run it:
 * refused (`null`) when {@link isSafeBannedNameRegex} rejects it or it does
 * not compile — rules stored before a check tightened must not run either —
 * and otherwise case-insensitive, preferring Unicode mode. The log-ingest
 * worker's enforcement matcher and {@link matchBannedName} (the API check and
 * the web preview) both compile through here, so they never disagree.
 *
 * @param pattern - The stored rule pattern.
 * @returns The compiled regex, or `null` for an unsafe or invalid pattern.
 */
export function createBannedNameRegex(pattern: string): RegExp | null {
  if (!isSafeBannedNameRegex(pattern)) return null;
  try {
    return compileRegexPreferringUnicode(pattern);
  } catch {
    return null;
  }
}

/**
 * Invisible format characters a player can splice into a nickname to dodge a
 * plain-text rule: soft hyphen, Mongolian vowel separator, zero-width
 * space/non-joiner/joiner, directional marks, bidi embeddings and isolates,
 * word joiner and invisible operators, and the BOM / zero-width no-break space.
 */
const INVISIBLE_FORMAT_CHARS =
  /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/**
 * Folds text for `exact` and `substring` banned-name comparison: Unicode
 * NFKC (full-width and stylised compatibility letters become plain ones),
 * invisible format characters removed, then lower-cased. Applied to both the
 * rule pattern and the nickname, so `ＡＤＭＩＮ` or `ad\u200Bmin` still hit
 * an `admin` rule. Regex rules see the raw nickname instead, so a rule can
 * still target the invisible or full-width characters themselves.
 *
 * @param text - A rule pattern or a nickname.
 * @returns The folded comparison key.
 */
export function foldBannedNameText(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE_FORMAT_CHARS, '').toLowerCase();
}

const REGEX_CACHE_LIMIT = 512;
/** Compiled regexes by pattern (see {@link createBannedNameRegex}); `null` marks an unsafe or invalid pattern. */
const compiledRegexCache = new Map<string, RegExp | null>();

function compileBannedNameRegex(pattern: string): RegExp | null {
  const cached = compiledRegexCache.get(pattern);
  if (cached !== undefined) return cached;
  const compiled = createBannedNameRegex(pattern);
  if (compiledRegexCache.size >= REGEX_CACHE_LIMIT) compiledRegexCache.clear();
  compiledRegexCache.set(pattern, compiled);
  return compiled;
}

/**
 * Whether one rule matches `nickname`: `exact` and `substring` compare
 * {@link foldBannedNameText} keys, `regex` runs {@link createBannedNameRegex}
 * against the raw nickname. An empty, unsafe or invalid pattern never matches.
 */
export function matchBannedName(
  pattern: string,
  matchType: BannedNameMatchType,
  nickname: string,
): boolean {
  if (pattern.length === 0) return false;
  if (matchType === 'exact') {
    return foldBannedNameText(nickname) === foldBannedNameText(pattern);
  }
  if (matchType === 'substring') {
    const folded = foldBannedNameText(pattern);
    return folded.length > 0 && foldBannedNameText(nickname).includes(folded);
  }
  return compileBannedNameRegex(pattern)?.test(nickname) ?? false;
}

/** Minimal shape `findBannedNameRuleMatch` needs from a `banned_name_rules` row. */
export interface BannedNameRuleForMatch {
  id: string;
  pattern: string;
  match_type: BannedNameMatchType;
  action: BannedNameAction;
  reason: string | null;
}

/**
 * Finds the first rule matching `nickname`, mirroring the log-ingest worker's
 * evaluation order: exact rules first, then substring, then regex; within a
 * tier, rules are tried in the order they appear in `rules` (callers should
 * pass rules pre-sorted by `created_at`, `id` ascending, and pre-filtered to
 * active rules only — the same order `BannedNameRuleCache` loads). Invalid
 * regex rules never match (matchBannedName swallows compile errors) rather
 * than throwing, so one bad rule can't break a check for every other rule.
 */
export function findBannedNameRuleMatch<T extends BannedNameRuleForMatch>(
  rules: readonly T[],
  nickname: string,
): T | null {
  const buckets: Record<BannedNameMatchType, T[]> = { exact: [], substring: [], regex: [] };
  for (const rule of rules) {
    if (!isBannedNameMatchType(rule.match_type)) continue;
    buckets[rule.match_type].push(rule);
  }
  for (const tier of [buckets.exact, buckets.substring, buckets.regex]) {
    for (const rule of tier) {
      if (matchBannedName(rule.pattern, rule.match_type, nickname)) return rule;
    }
  }
  return null;
}
