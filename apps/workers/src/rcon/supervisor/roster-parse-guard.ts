import type { ListPlayersParse, RconPlayer } from '../parse-list-players.js';
import type { ListSquadsParse, RconSquad } from '../parse-list-squads.js';
import type { SquadServerInfo } from '../parse-server-info.js';
import { redactRconSample } from '../redact.js';
import type { SupervisorOptions, Target } from './types.js';

/** At most one warning per problem per server in this window; polls run every 2 s. */
const WARN_INTERVAL_MS = 60_000;

/**
 * A roster the poller must not apply: the reply carried rows the parsers could
 * not read, or the player list is short of what the server reports.
 */
type RosterParseProblem = 'players' | 'squads';

/**
 * A parsed roster this many players (or this share of the reported count,
 * whichever is larger) short of the server's own player count is distrusted.
 * The slack covers a player who joins between `ListPlayers` and
 * `ShowServerInfo`; a reply cut off mid-way is short by far more.
 */
const SHORT_ROSTER_MIN_GAP = 3;
const SHORT_ROSTER_MIN_SHARE = 0.1;

/**
 * What a roster refresh may trust. A `*Ok` flag is false when the reply listed
 * rows the parser could not read — none of them (the parser no longer matches
 * Squad's format, as on build 25594911, issue #126) or only some — or, for the
 * players, when the list is shorter than the server's reported player count.
 * Such a list is not the server's roster, so the caller keeps the previous one.
 */
export interface RosterRead {
  players: RconPlayer[];
  squads: RconSquad[];
  playersOk: boolean;
  squadsOk: boolean;
  /** The problems as published in `rcon:status.roster_parse_error`; `null` when both replies parsed. */
  problems: RosterParseProblem[] | null;
}

/**
 * Detects rosters that must not be applied. A strict regex that stops matching
 * returns `[]`, which the poller used to publish as "0 players, 0 squads" and
 * which {@link SquadHistory.trackSquads} read as every squad disbanding; one
 * that matches only some rows returns a shrunken list that would close the
 * sessions and disband the squads of everyone it dropped. The guard separates
 * "the server is empty" (no rows) from "the reply is unreadable or incomplete"
 * (rows the parser dropped, or fewer players than the server reports), logs a
 * redacted sample of the latter once a minute, emits a `rcon.roster_distrusted`
 * diagnostic event, and tells the poller to keep the last good data.
 */
export class RosterParseGuard {
  private readonly lastWarnAt = new Map<string, number>();

  constructor(
    private readonly target: Target,
    private readonly opts: SupervisorOptions,
  ) {}

  /**
   * Judges one `ListPlayers` + `ListSquads` pair.
   *
   * @param players - the parsed `ListPlayers` reply
   * @param squads - the parsed `ListSquads` reply
   * @param reportedPlayerCount - the player count the server itself reported
   *   (`ShowServerInfo`) around the same time, `null` when none is at hand
   * @returns the lists plus whether each can be trusted
   */
  inspect(
    players: ListPlayersParse,
    squads: ListSquadsParse,
    reportedPlayerCount: number | null = null,
  ): RosterRead {
    const problems: RosterParseProblem[] = [];
    const parsedPlayers = players.players.length;
    if (players.activeRows > parsedPlayers) {
      problems.push('players');
      this.distrust(
        'players',
        parsedPlayers === 0
          ? 'ListPlayers reply has rows but none parsed'
          : 'ListPlayers reply has rows the parser dropped',
        {
          rows: players.activeRows,
          parsed: parsedPlayers,
          sample: redactRconSample(players.unparsedRows),
        },
      );
    } else if (isShortRoster(parsedPlayers, reportedPlayerCount)) {
      problems.push('players');
      this.distrust('players', 'ListPlayers roster is shorter than the server reported', {
        parsed: parsedPlayers,
        reported: reportedPlayerCount,
      });
    }
    if (squads.squadRows > squads.squads.length) {
      problems.push('squads');
      this.distrust(
        'squads',
        squads.squads.length === 0
          ? 'ListSquads reply has rows but none parsed'
          : 'ListSquads reply has rows the parser dropped',
        {
          rows: squads.squadRows,
          parsed: squads.squads.length,
          sample: redactRconSample(squads.unparsedRows),
        },
      );
    }
    return {
      players: players.players,
      squads: squads.squads,
      playersOk: !problems.includes('players'),
      squadsOk: !problems.includes('squads'),
      problems: problems.length > 0 ? problems : null,
    };
  }

  /**
   * Notes a `ShowServerInfo` / `ShowNextMap` reply that carried text but yielded
   * no map. The stale map the panel kept showing after build 25594911 could be a
   * renamed field; the keys name it without logging any value.
   *
   * @param rawInfo - the raw `ShowServerInfo` reply
   * @param info - its parse, `null` when it was not a JSON object
   */
  inspectServerInfo(rawInfo: string, info: SquadServerInfo | null): void {
    if (!rawInfo.trim() || info?.map_name) return;
    this.warn('server_info', 'ShowServerInfo reply yielded no map name', {
      keys: topLevelKeys(rawInfo),
      sample: info === null ? redactRconSample([rawInfo.trim()], 1) : undefined,
    });
  }

  /**
   * @param rawNextMap - the raw `ShowNextMap` reply
   * @param parsed - whether it matched the known sentence
   */
  inspectNextMap(rawNextMap: string, parsed: boolean): void {
    if (!rawNextMap.trim() || parsed) return;
    this.warn('next_map', 'ShowNextMap reply did not match the known format', {
      sample: redactRconSample([rawNextMap.trim()], 1),
    });
  }

  /**
   * Logs a warning tagged with `problem: key`, at most once per
   * {@link WARN_INTERVAL_MS} per `throttleKey`.
   *
   * @returns `false` when the previous warning under `throttleKey` is too recent and nothing was logged
   */
  private warn(
    key: string,
    message: string,
    fields: Record<string, unknown>,
    throttleKey: string = key,
  ): boolean {
    const now = Date.now();
    const last = this.lastWarnAt.get(throttleKey);
    if (last !== undefined && now - last < WARN_INTERVAL_MS) return false;
    this.lastWarnAt.set(throttleKey, now);
    this.opts.log.warn({ serverId: this.target.serverId, problem: key, ...fields }, message);
    return true;
  }

  /**
   * A roster the poller will not apply: the throttled warning plus the
   * diagnostic event. The throttle is per distinct `message`, so a roster that
   * goes from unreadable to partly readable is reported again at once.
   */
  private distrust(
    key: RosterParseProblem,
    message: string,
    fields: Record<string, unknown>,
  ): void {
    if (!this.warn(key, message, fields, message)) return;
    this.opts.diag
      ?.emit({
        component: 'worker-rcon',
        kind: 'rcon.roster_distrusted',
        severity: 'warn',
        serverId: this.target.serverId,
        message,
        payload: { problem: key, ...fields },
      })
      .catch(() => undefined);
  }
}

/**
 * Whether a parsed player list is too short to be the server's roster: the
 * server reports more players than were listed by more than the slack.
 */
function isShortRoster(parsed: number, reported: number | null): boolean {
  if (reported === null) return false;
  const slack = Math.max(SHORT_ROSTER_MIN_GAP, reported * SHORT_ROSTER_MIN_SHARE);
  return reported - parsed > slack;
}

function topLevelKeys(raw: string): string[] | undefined {
  try {
    const doc: unknown = JSON.parse(raw);
    return doc && typeof doc === 'object' ? Object.keys(doc).slice(0, 60) : undefined;
  } catch {
    return undefined;
  }
}
