/**
 * Squad log patterns, validated against v10.3.1 actual output (§0A.5).
 *
 * Each raw log line looks like:
 *   [YYYY.MM.DD-HH.MM.SS:mmm][<tick>]<Category>: [<Verbosity>: ]<message>
 *
 * `parseLine` strips the prefix + verbosity and returns `{ category, message, ts, tick }`.
 * The event patterns below operate on `message` alone; `handleMessage` additionally
 * switches on `category` where relevant.
 */

export interface LogLine {
  ts: Date;
  tick: number;
  category: string;
  verbosity: string | null;
  raw: string;
  message: string;
}

const PREFIX =
  /^\[(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2}):(\d{3})\]\[\s*(\d+)\](Log[A-Za-z0-9_]+): (?:(Display|Verbose|Warning|Error): )?(.*)$/;

export function parseLine(line: string): LogLine | null {
  const match = PREFIX.exec(line);
  if (!match) return null;
  const ts = new Date(
    Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
      Number(match[7]),
    ),
  );
  return {
    ts,
    tick: Number(match[8]),
    category: match[9] as string,
    verbosity: match[10] ?? null,
    raw: line,
    message: match[11] as string,
  };
}

// Patterns operate on the `message` portion (category already consumed).

export const BEACON_BIND = /^Created socket for bind address: 0\.0\.0\.0:(\d{4,5})$/;

export const MATCH_STATE_CHANGED = /^Match State Changed from (\S+) to (\S+)$/;

export const RCON_ADMIN_COMMAND = /^ADMIN COMMAND: (.+?) from (RCON|\S+)$/;

export const SERVER_EXIT_CODE =
  /^FUnixPlatformMisc::RequestExit\(bForce=(true|false), ReturnCode=(\d+)\)/;

/**
 * `RequestExit` return codes that mean an orderly stop: 0 (clean exit) and 128 plus the signal
 * that asked the server to terminate, 129 (SIGHUP, the nightly restart), 130 (SIGINT) and
 * 143 (SIGTERM). Any other code is a crash.
 */
export const ORDERLY_EXIT_CODES: ReadonlySet<number> = new Set([0, 129, 130, 143]);

export const PLAYER_JOIN_SUCCEEDED = /^Join succeeded: (.+)$/;

/**
 * `LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/...:PersistentLevel.BP_PlayerController_C_<n>
 * (IP: <ip> | Online IDs: EOS: <eos> steam: <steam>)` — the only connect line that carries the
 * address and both ids; the name arrives on the `Join succeeded` line with the same chain id
 * (SquadJS `player-connected.js` and `player-join-succeeded.js` join them the same way). A player
 * without a Steam id (Epic only) does not match.
 */
export const PLAYER_POST_LOGIN =
  /^PostLogin: NewPlayer: .*?PersistentLevel\.\S+ \(IP: (\d{1,3}(?:\.\d{1,3}){3}) \| Online IDs: EOS: ([0-9a-f]{32}) steam: (\d{17})\)/i;

/**
 * `LogNet: UChannel::Close: ... PC: <PlayerController>_C_<n>, ... UniqueId: RedpointEOS:<eos>` — the
 * disconnect line names the EOS id only (upper case possible), never a Steam id. Like SquadJS and
 * SquadTS it requires the player controller: a connection that was refused before login closes with
 * `PC: NULL` and must not count as a player leaving.
 */
export const PLAYER_DISCONNECT =
  /^UChannel::Close: .+PC: \S*PlayerController_C_\d+, .+UniqueId: RedpointEOS:([0-9a-f]{32})\b/i;

/**
 * Benign engine noise, matched against a parsed line's structural fields —
 * category, verbosity, and the *start* of the message — never the raw line.
 * Player-controlled text (nicknames in `LogNet: Join succeeded: <name>`, chat
 * in `LogSquad: ChatMessage: ... : <text>`) can contain any of these markers,
 * so an unanchored raw-line match would let a player drop their own join or
 * chat line (#930).
 */
interface BenignNoiseRule {
  category: string;
  verbosities: readonly string[];
  message: RegExp;
}

const BENIGN_NOISE: readonly BenignNoiseRule[] = [
  {
    category: 'LogStreaming',
    verbosities: ['Error', 'Warning'],
    message:
      /^CreateExport: .+ (?:EngineFailedStartAudio|PropellerMistEffectsAudio|SQCenterOfMassWaterFX)/,
  },
  { category: 'LogSquad', verbosities: ['Error'], message: /^Failed to spawn EquipableItem/ },
  { category: 'LogRedpointEOS', verbosities: ['Verbose'], message: /^/ },
  { category: 'LogStreaming', verbosities: ['Warning'], message: /^Skipped failed export/ },
];

/** True when a parsed log line is known engine noise that carries no event. */
export function isBenignNoise(line: LogLine): boolean {
  return BENIGN_NOISE.some(
    (rule) =>
      rule.category === line.category &&
      line.verbosity !== null &&
      rule.verbosities.includes(line.verbosity) &&
      rule.message.test(line.message),
  );
}

const SQUAD_FATAL_ERROR = /^\[(?<ts>[^\]]+)\]\[ *\d+\]Fatal error: (?<msg>.*)$/;
/**
 * Anchored to the line start (optionally behind the standard `[ts][id]Category:`
 * prefix) so the phrase typed into player chat cannot raise a fatal diagnostic.
 */
const SQUAD_ASSERTION_FAILED =
  /^(?:\[[^\]]+\]\[ *\d+\]\w+: (?:Error: )?)?Assertion failed: (?<msg>.*) \[File:(?<file>[^\]]+) Line: (?<line>\d+)\]/;

export interface SquadFatalMatch {
  ts: string | null;
  message: string;
  file: string | null;
  line: number | null;
}

/**
 * Detects a crash-grade line (`Fatal error:` or `Assertion failed:`). `LogExit:` lines are not
 * fatal: Unreal writes them at every orderly shutdown, and the exit itself is reported through
 * `RequestExit` ({@link ORDERLY_EXIT_CODES}).
 */
export function detectSquadFatal(line: string): SquadFatalMatch | null {
  const assertion = SQUAD_ASSERTION_FAILED.exec(line);
  if (assertion?.groups) {
    return {
      ts: null,
      message: assertion.groups.msg ?? '',
      file: assertion.groups.file ?? null,
      line: Number(assertion.groups.line),
    };
  }
  const fatal = SQUAD_FATAL_ERROR.exec(line);
  if (fatal?.groups) {
    return {
      ts: fatal.groups.ts ?? null,
      message: fatal.groups.msg ?? '',
      file: null,
      line: null,
    };
  }
  return null;
}
