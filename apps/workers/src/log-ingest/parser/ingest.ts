import type { EventEnvelope } from '@squad/shared-types';
import { v5 as uuidv5 } from 'uuid';
import { type ParsedChat, parseChatFromLogLine } from './chat.js';
import {
  type CombatIdentity,
  type CombatRecordCommand,
  identityKey,
  parseCombat,
  parsePossess,
  type VehicleRecordCommand,
} from './combat.js';
import { MatchAssembler, type MatchCommand, parseNewGame, parseRoundTickets } from './match.js';
import {
  BEACON_BIND,
  detectSquadFatal,
  isBenignNoise,
  MATCH_STATE_CHANGED,
  PLAYER_DISCONNECT,
  PLAYER_EOS_CONNECTION,
  PLAYER_JOIN_SUCCEEDED,
  PLAYER_REMOTE_ADDR,
  parseLine,
  RCON_ADMIN_COMMAND,
  SERVER_EXIT_CODE,
} from './patterns.js';
import { type ParsedReport, parseReportFromLogLine } from './report.js';
import { VehicleDestroyDetector } from './vehicle-health.js';
import {
  parseVoteBallot,
  parseVoteEnd,
  parseVoteStart,
  VoteAssembler,
  type VoteRecordCommand,
} from './vote.js';
import { WoundTracker } from './wounds.js';

const LOG_EVENT_NAMESPACE = '5f4df020-f9ac-5e7d-a813-bec3e6eb3b42';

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

/** One instance per Squad server under observation. */
export class LogIngestor {
  private readonly serverId: string;
  private readonly beaconPort: number;
  // FIFO queues, not single slots: two connects can interleave their
  // RemoteAddr/Join/EOS lines (e.g. A's RemoteAddr, B's RemoteAddr, A's
  // Join, B's Join, ...), and a single slot per kind would let the second
  // connect's line silently overwrite the first's, cross-assigning IP/name
  // between the two players (#63 finding 931). The game server still emits
  // each connect's own three lines in order relative to each other, so
  // matching the oldest pending item of the other kind (within the
  // correlation window) keeps connects paired correctly.
  private readonly pendingJoins: Array<{ name: string; ts: number; ip: string | null }> = [];
  private readonly pendingIps: Array<{ ip: string; ts: number }> = [];
  private static readonly MAX_PENDING_CORRELATIONS = 64;
  private readonly joinCorrelationWindowMs: number;
  private readonly onParseError?: ((report: ParseErrorReport) => void) | undefined;
  private readonly onSquadFatal?: ((report: SquadFatalReport) => void) | undefined;
  private readonly onReport?: ((report: ParsedReport) => void) | undefined;
  private readonly onMatch?: ((command: MatchCommand) => void) | undefined;
  private readonly matchAssembler: MatchAssembler;
  private readonly onChat?: ((chat: ParsedChat) => void) | undefined;
  private readonly onVote?: ((command: VoteRecordCommand) => void) | undefined;
  private readonly voteAssembler: VoteAssembler;
  private readonly onCombat?: ((command: CombatRecordCommand) => void) | undefined;
  private readonly onVehicle?: ((command: VehicleRecordCommand) => void) | undefined;
  private readonly occupiedVehicleByPlayer = new Map<string, string>();
  private readonly wounds = new WoundTracker();
  private readonly vehicleDestroy = new VehicleDestroyDetector();
  // Squad prints every `Match State Changed` line twice, under LogGameMode and
  // under LogGameState a few milliseconds apart (squad v10.3.1 capture, see
  // patterns.test.ts), so a transition is applied only when it changes the state.
  // Reset on a new world and on a server exit, where the sequence starts over.
  private matchState: string | null = null;

  constructor(params: {
    serverId: string;
    beaconPort: number;
    joinCorrelationWindowMs?: number;
    onParseError?: ((report: ParseErrorReport) => void) | undefined;
    onSquadFatal?: ((report: SquadFatalReport) => void) | undefined;
    onReport?: ((report: ParsedReport) => void) | undefined;
    onMatch?: ((command: MatchCommand) => void) | undefined;
    onChat?: ((chat: ParsedChat) => void) | undefined;
    onVote?: ((command: VoteRecordCommand) => void) | undefined;
    onCombat?: ((command: CombatRecordCommand) => void) | undefined;
    onVehicle?: ((command: VehicleRecordCommand) => void) | undefined;
  }) {
    this.serverId = params.serverId;
    this.beaconPort = params.beaconPort;
    this.joinCorrelationWindowMs = params.joinCorrelationWindowMs ?? 2500;
    this.onParseError = params.onParseError;
    this.onSquadFatal = params.onSquadFatal;
    this.onReport = params.onReport;
    this.onMatch = params.onMatch;
    this.matchAssembler = new MatchAssembler(params.serverId);
    this.onChat = params.onChat;
    this.onVote = params.onVote;
    this.voteAssembler = new VoteAssembler(params.serverId);
    this.onCombat = params.onCombat;
    this.onVehicle = params.onVehicle;
  }

  ingest(line: string): EventEnvelope[] {
    const parsed = parseLine(line);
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
    if (this.onVote) this.handleVoteLine(parsed);
    if (this.onCombat || this.onVehicle) this.handleCombatLine(parsed);
    if (this.onReport) {
      const report = parseReportFromLogLine(parsed);
      if (report) {
        this.onReport(report);
        return [];
      }
    }
    try {
      return this.handleMessage(parsed.category, parsed.message, parsed.ts.toISOString());
    } catch (err) {
      this.onParseError?.({
        lineSample: line.slice(0, 200),
        regex: parsed.category,
        errorMessage: (err as Error).message,
      });
      return [];
    }
  }

  private handleMessage(category: string, message: string, ts: string): EventEnvelope[] {
    const events: EventEnvelope[] = [];

    if (category === 'LogWorld') {
      const newGame = parseNewGame(message);
      if (newGame) {
        this.feedMatch(this.matchAssembler.onNewGame(newGame.layer, ts));
        this.feedVote(this.voteAssembler.onServerDown(ts));
        this.occupiedVehicleByPlayer.clear();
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
        if (port === this.beaconPort) {
          events.push(this.build('server.ready', ts, { port }));
        }
        return events;
      }

      const remoteAddr = PLAYER_REMOTE_ADDR.exec(message);
      if (remoteAddr) {
        this.pushCorrelation(this.pendingIps, { ip: remoteAddr[1] as string, ts: Date.parse(ts) });
        return events;
      }

      const join = PLAYER_JOIN_SUCCEEDED.exec(message);
      if (join) {
        const joinTs = Date.parse(ts);
        const ip = this.consumeCorrelated(this.pendingIps, joinTs)?.ip ?? null;
        this.pushCorrelation(this.pendingJoins, { name: join[1] as string, ts: joinTs, ip });
        return events;
      }

      const disc = PLAYER_DISCONNECT.exec(message);
      if (disc) {
        this.occupiedVehicleByPlayer.delete(`steam:${disc[2]}`);
        if (disc[1]) this.occupiedVehicleByPlayer.delete(`eos:${disc[1]}`);
        events.push(
          this.build('player.disconnected', ts, {
            eos_id: disc[1] ?? null,
            steam_id64: disc[2],
            reason: null,
          }),
        );
        return events;
      }
    }

    if (category === 'LogGameMode' || category === 'LogGameState') {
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
      const admin = RCON_ADMIN_COMMAND.exec(message);
      if (admin) {
        events.push(
          this.build('rcon.admin_command', ts, {
            summary: admin[1],
            source: admin[2],
          }),
        );
      }
      return events;
    }

    if (category === 'LogCore') {
      const exit = SERVER_EXIT_CODE.exec(message);
      if (exit) {
        const code = Number(exit[2]);
        const type = code === 143 || code === 0 ? 'server.stopped' : 'server.crashed';
        events.push(this.build(type, ts, { exit_code: code }));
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
        this.feedVote(this.voteAssembler.onServerDown(ts));
        this.occupiedVehicleByPlayer.clear();
        this.wounds.clear();
        this.vehicleDestroy.clear();
        this.matchState = null;
      }
      return events;
    }

    if (category.startsWith('LogRedpointEOS') || category === 'LogEOS') {
      const eos = PLAYER_EOS_CONNECTION.exec(message);
      if (eos) {
        const join = this.consumeCorrelated(this.pendingJoins, Date.parse(ts));
        if (join) {
          events.push(
            this.build('player.connected', ts, {
              name: join.name,
              eos_id: eos[1],
              steam_id64: eos[2],
              ip: join.ip,
            }),
          );
        }
      }
      return events;
    }

    return events;
  }

  /** Appends to a correlation queue, dropping the oldest entry past the cap. */
  private pushCorrelation<T>(queue: T[], entry: T): void {
    queue.push(entry);
    while (queue.length > LogIngestor.MAX_PENDING_CORRELATIONS) queue.shift();
  }

  /**
   * Pops the oldest queued item that is still within the correlation window
   * of `ts`, discarding any stale items in front of it. FIFO order (not
   * "most recent") is what keeps two interleaved connects paired correctly.
   */
  private consumeCorrelated<T extends { ts: number }>(queue: T[], ts: number): T | null {
    while (queue.length > 0) {
      const item = queue.shift() as T;
      const age = ts - item.ts;
      if (age >= 0 && age < this.joinCorrelationWindowMs) return item;
    }
    return null;
  }

  private feedMatch(commands: MatchCommand[]): void {
    if (!this.onMatch) return;
    for (const command of commands) this.onMatch(command);
  }

  private handleVoteLine(parsed: ReturnType<typeof parseLine>): void {
    if (!parsed) return;
    const start = parseVoteStart(parsed);
    if (start) {
      this.feedVote(this.voteAssembler.onVoteStart(start));
      return;
    }
    const ballot = parseVoteBallot(parsed);
    if (ballot) {
      this.feedVote(this.voteAssembler.onVoteBallot(ballot));
      return;
    }
    const end = parseVoteEnd(parsed);
    if (end) this.feedVote(this.voteAssembler.onVoteEnd(end));
  }

  private feedVote(commands: VoteRecordCommand[]): void {
    if (!this.onVote) return;
    for (const command of commands) this.onVote(command);
  }

  private handleCombatLine(parsed: ReturnType<typeof parseLine>): void {
    if (!parsed) return;

    const possess = parsePossess(parsed);
    if (possess) {
      this.updateOccupiedVehicle(possess.identity, possess.vehicle);
      return;
    }

    if (this.onVehicle) {
      const vehicle = this.vehicleDestroy.observe(parsed);
      if (vehicle) {
        this.onVehicle({
          ...vehicle,
          attackerVehicle: this.attackerVehicleFor(vehicle.attacker),
          serverId: this.serverId,
        });
        return;
      }
    }

    if (this.onCombat) {
      const combat = parseCombat(parsed);
      if (combat) {
        const attackerVehicle = this.attackerVehicleFor(combat.attacker);
        const resolved = this.wounds.observe(combat, attackerVehicle);
        this.onCombat({
          ...combat,
          attackerVehicle: resolved ? resolved.attackerVehicle : attackerVehicle,
          ...(resolved ? { resolvedWeapon: resolved.weapon } : {}),
          serverId: this.serverId,
        });
      }
    }
  }

  private updateOccupiedVehicle(identity: CombatIdentity, vehicle: string | null): void {
    const key = identityKey(identity);
    if (vehicle) this.occupiedVehicleByPlayer.set(key, vehicle);
    else this.occupiedVehicleByPlayer.delete(key);
  }

  private attackerVehicleFor(attacker: CombatIdentity | null): string | null {
    if (!attacker) return null;
    return this.occupiedVehicleByPlayer.get(identityKey(attacker)) ?? null;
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
