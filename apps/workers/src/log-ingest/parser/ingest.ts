import type { EventEnvelope } from '@squad/shared-types';
import { v5 as uuidv5 } from 'uuid';
import { parseAdminBan, parseBannedPreLogin } from './ban.js';
import { type ParsedChat, parseChatFromLogLine } from './chat.js';
import {
  type CombatIdentity,
  type CombatRecordCommand,
  identityKey,
  isEnteredVehicleLine,
  isExitedVehicleLine,
  normalizeName,
  type ParsedPossess,
  parseCombat,
  parsePossess,
  type VehicleRecordCommand,
} from './combat.js';
import {
  LineFamilyCanary,
  type LineFamilyReport,
  looksLikePossessLine,
  looksLikeVehicleEnterLine,
  looksLikeVehicleExitLine,
} from './line-families.js';
import { MatchAssembler, type MatchCommand, parseNewGame, parseRoundTickets } from './match.js';
import {
  BEACON_BIND,
  detectSquadFatal,
  isBenignNoise,
  type LogLine,
  MATCH_STATE_CHANGED,
  ORDERLY_EXIT_CODES,
  PLAYER_DISCONNECT,
  PLAYER_JOIN_SUCCEEDED,
  PLAYER_POST_LOGIN,
  parseLine,
  RCON_ADMIN_COMMAND,
  SERVER_EXIT_CODE,
} from './patterns.js';
import { VehicleDestroyDetector } from './vehicle-health.js';
import { WoundTracker } from './wounds.js';

const LOG_EVENT_NAMESPACE = '5f4df020-f9ac-5e7d-a813-bec3e6eb3b42';

/** A `PostLogin` line waiting for the `Join succeeded` line that names the player. */
interface PendingLogin {
  chainId: number;
  ts: number;
  ip: string;
  eosId: string;
  steamId64: string;
}

export interface ParseErrorReport {
  lineSample: string;
  regex: string;
  errorMessage: string;
}

export interface SquadFatalReport {
  message: string;
  ts: string | null;
  file: string | null;
  line: number | null;
  raw: string;
}

/**
 * The pawn a player holds other than a soldier and, when the possess line named it, the seat (see
 * `ParsedPossess.seat`): a vehicle of the client export, or another pawn (`pawn`) that is kept raw but
 * never counts as a vehicle.
 */
interface OccupiedSeat {
  vehicle: string | null;
  pawn: string | null;
  seat: string | null;
  seatActor: string | null;
  /** Log time of the line that set the stay, in epoch milliseconds. */
  enteredAtMs: number;
}

/**
 * A plain `OnUnPossess()` this close after the entry that set the stay (log time) is taken as the
 * release of the soldier pawn, not as an exit. Unverified assumption until a Training capture (#224):
 * a vehicle entry logs `OnPossess(... Entered Vehicle ...)` before the plain `OnUnPossess(PC=...)` of the
 * soldier pawn, the order the SquadTS capture shows for exits. If it were the other way round, the
 * unpossess would find no stay and this grace would never be used.
 */
const ENTRY_UNPOSSESS_GRACE_MS = 1000;

const ACTOR_NAME = /^(?<actorClass>.+)_C_(?<instance>\d+)$/;

/**
 * True when an exit line names the seat of the stay: the same hull and seat number and, when both lines
 * name an actor of the same class, the same instance of it. The turret and the hull of one vehicle are
 * different actors with different instance numbers, so lines that name different classes cannot tell
 * two vehicles apart and are not compared: the exit is honoured, the safe side, since a stay that
 * outlived its exit would credit later kills to the vehicle until the soldier possess that follows an
 * exit. Unverified: that a seat's enter and exit lines name the same actor class; no capture shows both
 * lines of one seat.
 */
function isSameSeat(held: OccupiedSeat, exit: ParsedPossess): boolean {
  if (held.seat !== exit.seat) return false;
  const heldActor = held.seatActor ? ACTOR_NAME.exec(held.seatActor)?.groups : undefined;
  const exitActor = exit.seatActor ? ACTOR_NAME.exec(exit.seatActor)?.groups : undefined;
  if (!heldActor || !exitActor || heldActor.actorClass !== exitActor.actorClass) return true;
  return heldActor.instance === exitActor.instance;
}

function isWithinEntryGrace(held: OccupiedSeat, unpossessAtMs: number): boolean {
  const elapsedMs = unpossessAtMs - held.enteredAtMs;
  return elapsedMs >= 0 && elapsedMs <= ENTRY_UNPOSSESS_GRACE_MS;
}

/** One instance per Squad server under observation. */
export class LogIngestor {
  private readonly serverId: string;
  private readonly beaconPort: number;
  // A FIFO queue, not a single slot: two connects can interleave their PostLogin and Join
  // succeeded lines, and a single slot would let the second PostLogin overwrite the first,
  // cross-assigning ids and IP between the two players (#63 finding 931). The two lines of one
  // connect share the log chain id, which pairs them exactly. A Join succeeded whose chain id has
  // no queued PostLogin is dropped: taking the oldest entry instead would hand the identity (ids,
  // IP) of a player whose Join never arrived to the next one.
  private readonly pendingLogins: PendingLogin[] = [];
  private static readonly MAX_PENDING_CORRELATIONS = 64;
  private readonly joinCorrelationWindowMs: number;
  private readonly onParseError?: ((report: ParseErrorReport) => void) | undefined;
  private readonly onSquadFatal?: ((report: SquadFatalReport) => void) | undefined;
  private readonly onMatch?: ((command: MatchCommand) => void) | undefined;
  private readonly matchAssembler: MatchAssembler;
  private readonly onChat?: ((chat: ParsedChat) => void) | undefined;
  private readonly onCombat?: ((command: CombatRecordCommand) => void) | undefined;
  private readonly onVehicle?: ((command: VehicleRecordCommand) => void) | undefined;
  private readonly occupiedSeatByPlayer = new Map<string, OccupiedSeat>();
  /**
   * The soldier pawn each player last spawned as, under the player's id key and under the
   * `name:` key: the `Wound()` / `Die()` lines name the victim by name only. Cleared at a new
   * game, when every player spawns again.
   */
  private readonly soldierByPlayer = new Map<string, string>();
  private readonly lineFamilies: Pick<LineFamilyCanary, 'record'> | null;
  private readonly wounds = new WoundTracker();
  private readonly vehicleDestroy: VehicleDestroyDetector;
  // Squad prints every `Match State Changed` line twice, under LogGameMode and
  // under LogGameState a few milliseconds apart (squad v10.3.1 capture, see
  // patterns.test.ts), so a transition is applied only when it changes the state.
  // Reset on a new world and on a server exit, where the sequence starts over.
  private matchState: string | null = null;
  // True from a RequestExit line until the next beacon bind line. Squad also writes that bind
  // line on every map load, so only a bind that follows an exit this ingestor saw is a server
  // start (#270).
  private exitSeen = false;
  /**
   * The timestamp the newest well-formed line carried, whatever the line said (noise included).
   * It is the line's own time, not the time it was read, so a re-read of old lines after a
   * reconnect does not look like a live feed.
   */
  lastLineAt: Date | null = null;

  constructor(params: {
    serverId: string;
    beaconPort: number;
    joinCorrelationWindowMs?: number;
    onParseError?: ((report: ParseErrorReport) => void) | undefined;
    onSquadFatal?: ((report: SquadFatalReport) => void) | undefined;
    onMatch?: ((command: MatchCommand) => void) | undefined;
    onChat?: ((chat: ParsedChat) => void) | undefined;
    onCombat?: ((command: CombatRecordCommand) => void) | undefined;
    onVehicle?: ((command: VehicleRecordCommand) => void) | undefined;
    /** Receives the seen-versus-matched counts of the possess, seat and vehicle health lines, see `LineFamilyCanary`. */
    onLineFamily?: ((report: LineFamilyReport) => void) | undefined;
    /** Clock of the canary's once-an-hour report of a healthy window, in epoch milliseconds; `Date.now` by default. */
    now?: (() => number) | undefined;
    /**
     * True while the caller replays lines it already processed (see `createPrimableIngestor`): the
     * canary then counts nothing, so a replay neither fills a window twice nor uses up a report.
     */
    isPriming?: (() => boolean) | undefined;
  }) {
    this.serverId = params.serverId;
    this.beaconPort = params.beaconPort;
    this.joinCorrelationWindowMs = params.joinCorrelationWindowMs ?? 2500;
    this.onParseError = params.onParseError;
    this.onSquadFatal = params.onSquadFatal;
    this.onMatch = params.onMatch;
    this.matchAssembler = new MatchAssembler(params.serverId);
    this.onChat = params.onChat;
    this.onCombat = params.onCombat;
    this.onVehicle = params.onVehicle;
    const canary = params.onLineFamily
      ? new LineFamilyCanary(params.onLineFamily, undefined, params.now)
      : null;
    const isPriming = params.isPriming;
    this.lineFamilies = canary && {
      record: (family, matched) => {
        if (!isPriming?.()) canary.record(family, matched);
      },
    };
    const lineFamilies = this.lineFamilies;
    this.vehicleDestroy = new VehicleDestroyDetector(
      lineFamilies ? (family, matched) => lineFamilies.record(family, matched) : null,
    );
  }

  ingest(line: string): EventEnvelope[] {
    const parsed = parseLine(line);
    if (parsed) this.lastLineAt = parsed.ts;
    if (parsed && isBenignNoise(parsed)) return [];
    const fatal = detectSquadFatal(line);
    if (fatal && this.onSquadFatal) {
      this.onSquadFatal({
        message: fatal.message,
        ts: fatal.ts,
        file: fatal.file,
        line: fatal.line,
        raw: line,
      });
    }
    if (!parsed) {
      if (!fatal && this.onParseError && line.startsWith('[')) {
        this.onParseError({
          lineSample: line.slice(0, 200),
          regex: 'PREFIX',
          errorMessage: 'log line did not match the timestamp/category prefix',
        });
      }
      return [];
    }
    if (this.onChat) {
      const chat = parseChatFromLogLine(parsed);
      if (chat) this.onChat(chat);
    }
    if (this.onCombat || this.onVehicle) this.handleCombatLine(parsed);
    try {
      return this.handleMessage(
        parsed.category,
        parsed.message,
        parsed.ts.toISOString(),
        parsed.tick,
      );
    } catch (err) {
      this.onParseError?.({
        lineSample: line.slice(0, 200),
        regex: parsed.category,
        errorMessage: (err as Error).message,
      });
      return [];
    }
  }

  private handleMessage(
    category: string,
    message: string,
    ts: string,
    chainId: number,
  ): EventEnvelope[] {
    const events: EventEnvelope[] = [];

    if (category === 'LogWorld') {
      const newGame = parseNewGame(message);
      if (newGame) {
        this.feedMatch(this.matchAssembler.onNewGame(newGame.layer, ts));
        this.occupiedSeatByPlayer.clear();
        this.soldierByPlayer.clear();
        this.wounds.clear();
        this.vehicleDestroy.clear();
        this.matchState = null;
      }
      return events;
    }

    if (category === 'LogSquadGameEvents' || category === 'LogGameEvents') {
      const tickets = parseRoundTickets(message);
      if (tickets) this.feedMatch(this.matchAssembler.onRoundTickets(tickets));
      return events;
    }

    if (category === 'LogNet') {
      const bind = BEACON_BIND.exec(message);
      if (bind) {
        const port = Number(bind[1]);
        if (port === this.beaconPort && this.exitSeen) {
          this.exitSeen = false;
          events.push(this.build('server.ready', ts, { port }));
        }
        return events;
      }

      const join = PLAYER_JOIN_SUCCEEDED.exec(message);
      if (join) {
        const login = this.takePendingLogin(chainId, Date.parse(ts));
        if (login) {
          events.push(
            this.build('player.connected', ts, {
              name: join[1],
              eos_id: login.eosId,
              steam_id64: login.steamId64,
              ip: login.ip,
            }),
          );
        }
        return events;
      }

      const disc = PLAYER_DISCONNECT.exec(message);
      if (disc) {
        const eosId = (disc[1] as string).toLowerCase();
        this.occupiedSeatByPlayer.delete(`eos:${eosId}`);
        this.soldierByPlayer.delete(`eos:${eosId}`);
        events.push(
          this.build('player.disconnected', ts, {
            eos_id: eosId,
            steam_id64: null,
            reason: null,
          }),
        );
        return events;
      }
    }

    if (category === 'LogGameMode' || category === 'LogGameState') {
      const refusedEosId = category === 'LogGameMode' ? parseBannedPreLogin(message) : null;
      if (refusedEosId) {
        events.push(this.build('ban.join_refused', ts, { eos_id: refusedEosId }));
        return events;
      }
      const ms = MATCH_STATE_CHANGED.exec(message);
      if (ms) {
        const [, from, to] = ms;
        if (to === this.matchState) return events;
        this.matchState = to ?? null;
        if (from === 'WaitingToStart' && to === 'InProgress') {
          events.push(this.build('match.started', ts, { from_state: from, to_state: to }));
          this.feedMatch(this.matchAssembler.onMatchStarted(ts));
        } else if (to === 'WaitingPostMatch' && from === 'InProgress') {
          events.push(this.build('match.ended', ts, { from_state: from, to_state: to }));
          this.feedMatch(this.matchAssembler.onMatchEnded(ts));
        }
        return events;
      }
      const tickets = parseRoundTickets(message);
      if (tickets) this.feedMatch(this.matchAssembler.onRoundTickets(tickets));
      return events;
    }

    if (category === 'LogSquad') {
      const login = PLAYER_POST_LOGIN.exec(message);
      if (login) {
        this.pendingLogins.push({
          chainId,
          ts: Date.parse(ts),
          ip: login[1] as string,
          eosId: (login[2] as string).toLowerCase(),
          steamId64: login[3] as string,
        });
        while (this.pendingLogins.length > LogIngestor.MAX_PENDING_CORRELATIONS) {
          this.pendingLogins.shift();
        }
        return events;
      }
      const admin = RCON_ADMIN_COMMAND.exec(message);
      if (admin) {
        events.push(
          this.build('rcon.admin_command', ts, {
            summary: admin[1],
            source: admin[2],
          }),
        );
      }
      const ban = parseAdminBan(message, new Date(ts));
      if (ban) {
        events.push(
          this.build('ban.observed', ts, {
            steam_id64: ban.steamId64,
            eos_id: ban.eosId,
            name: ban.name,
            admin_label: ban.adminLabel,
            source: ban.source,
            interval: ban.interval,
            expires_at: ban.expiresAt?.toISOString() ?? null,
          }),
        );
      }
      return events;
    }

    if (category === 'LogCore') {
      const exit = SERVER_EXIT_CODE.exec(message);
      if (exit) {
        const code = Number(exit[2]);
        const type = ORDERLY_EXIT_CODES.has(code) ? 'server.stopped' : 'server.crashed';
        events.push(this.build(type, ts, { exit_code: code }));
        this.exitSeen = true;
        // Either exit path can leave a match assembled in memory (e.g. a
        // clean stop mid-round); close it out for both, not only a crash,
        // so a clean restart never leaves an open match record (#63 finding
        // 933).
        this.feedMatch(
          this.matchAssembler.onServerDown(
            type === 'server.crashed' ? 'server_crashed' : 'server_restarted',
            ts,
          ),
        );
        this.occupiedSeatByPlayer.clear();
        this.soldierByPlayer.clear();
        this.wounds.clear();
        this.vehicleDestroy.clear();
        this.matchState = null;
      }
      return events;
    }

    return events;
  }

  /**
   * Removes and returns the pending `PostLogin` of the same log chain id as a `Join succeeded`
   * line. Entries at least one correlation window older than the line are discarded first, so a
   * chain id that Squad reuses later never pairs with a stale entry.
   */
  private takePendingLogin(chainId: number, ts: number): PendingLogin | null {
    const fresh = this.pendingLogins.filter(
      (login) => ts - login.ts < this.joinCorrelationWindowMs,
    );
    this.pendingLogins.splice(0, this.pendingLogins.length, ...fresh);
    const sameChain = this.pendingLogins.findIndex(
      (login) => login.chainId === chainId && login.ts <= ts,
    );
    if (sameChain < 0) return null;
    return this.pendingLogins.splice(sameChain, 1)[0] ?? null;
  }

  private feedMatch(commands: MatchCommand[]): void {
    if (!this.onMatch) return;
    for (const command of commands) this.onMatch(command);
  }

  private handleCombatLine(parsed: ReturnType<typeof parseLine>): void {
    if (!parsed) return;

    const possess = parsePossess(parsed);
    this.countPossessLine(parsed, possess);
    if (possess) {
      this.updateOccupiedVehicle(possess, parsed.ts.getTime());
      this.rememberSoldier(possess);
      return;
    }

    if (this.onVehicle) {
      const vehicle = this.vehicleDestroy.observe(parsed);
      if (vehicle) {
        this.onVehicle({
          ...vehicle,
          attackerVehicle: this.attackerVehicleFor(vehicle.attacker),
          attackerPawn: this.attackerPawnFor(vehicle.attacker),
          serverId: this.serverId,
        });
        return;
      }
    }

    if (this.onCombat) {
      const combat = parseCombat(parsed);
      if (combat) {
        const attackerVehicle = this.attackerVehicleFor(combat.attacker);
        const attackerPawn = this.attackerPawnFor(combat.attacker);
        const resolved = this.wounds.observe(combat, attackerVehicle, attackerPawn);
        this.onCombat({
          ...combat,
          attackerSoldier: this.soldierFor(combat.attacker),
          victimSoldier: this.soldierFor(combat.victim),
          attackerVehicle: resolved ? resolved.attackerVehicle : attackerVehicle,
          attackerPawn: resolved ? resolved.attackerPawn : attackerPawn,
          ...(resolved ? { resolvedWeapon: resolved.weapon } : {}),
          serverId: this.serverId,
        });
      }
    }
  }

  /** Feeds the seat and possess families of the canary; the health families are fed by `vehicleDestroy`. */
  private countPossessLine(parsed: LogLine, possess: ParsedPossess | null): void {
    if (!this.lineFamilies) return;
    if (looksLikeVehicleEnterLine(parsed)) {
      this.lineFamilies.record('vehicle_seat_enter', isEnteredVehicleLine(parsed));
    } else if (looksLikeVehicleExitLine(parsed)) {
      this.lineFamilies.record('vehicle_seat_exit', isExitedVehicleLine(parsed));
    } else if (looksLikePossessLine(parsed)) {
      this.lineFamilies.record('possess', possess !== null);
    }
  }

  private updateOccupiedVehicle(possess: ParsedPossess, atMs: number): void {
    const key = identityKey(possess.identity);
    if (possess.vehicle || possess.pawn) {
      this.occupiedSeatByPlayer.set(key, {
        vehicle: possess.vehicle,
        pawn: possess.pawn,
        seat: possess.seat,
        seatActor: possess.seatActor,
        enteredAtMs: atMs,
      });
      return;
    }
    // Squad writes the possess of the next pawn before the unpossess of the previous one, so the
    // exit of seat A arrives after the entry into seat B and must leave the player in seat B. A
    // second vehicle of the same type at the same seat number differs only by its instance.
    const held = this.occupiedSeatByPlayer.get(key);
    if (possess.seat !== null && held?.seat && !isSameSeat(held, possess)) return;
    // The same order holds for an entry: the soldier pawn is released right after the entry.
    if (possess.plainUnpossess && held && isWithinEntryGrace(held, atMs)) return;
    this.occupiedSeatByPlayer.delete(key);
  }

  private rememberSoldier(possess: ParsedPossess): void {
    if (!possess.soldier) return;
    this.soldierByPlayer.set(identityKey(possess.identity), possess.soldier);
    this.soldierByPlayer.set(`name:${normalizeName(possess.identity.name)}`, possess.soldier);
  }

  private soldierFor(player: CombatIdentity | null): string | null {
    if (!player) return null;
    return (
      this.soldierByPlayer.get(identityKey(player)) ??
      this.soldierByPlayer.get(`name:${normalizeName(player.name)}`) ??
      null
    );
  }

  private attackerVehicleFor(attacker: CombatIdentity | null): string | null {
    if (!attacker) return null;
    return this.occupiedSeatByPlayer.get(identityKey(attacker))?.vehicle ?? null;
  }

  private attackerPawnFor(attacker: CombatIdentity | null): string | null {
    if (!attacker) return null;
    return this.occupiedSeatByPlayer.get(identityKey(attacker))?.pawn ?? null;
  }

  private build(
    type: EventEnvelope['type'],
    ts: string,
    payload: Record<string, unknown>,
  ): EventEnvelope {
    const eventKey = stableStringify({
      server_id: this.serverId,
      type,
      ts,
      payload,
    });
    return {
      event_id: uuidv5(eventKey, LOG_EVENT_NAMESPACE),
      version: 1,
      type,
      server_id: this.serverId,
      ts,
      actor: { kind: 'system', id: null },
      correlation_id: null,
      payload,
    };
  }
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
