import type { RconRefreshScope } from '@squad/shared-config';
import type { RconClient } from '../client.js';
import { parseListPlayersDetailed, type RconPlayer } from '../parse-list-players.js';
import { parseListSquadsDetailed } from '../parse-list-squads.js';
import { parseServerInfo, type SquadServerInfo } from '../parse-server-info.js';
import { parseShowNextMap } from '../parse-show-next-map.js';
import {
  accruePlayerKitTime,
  closeServerSessions,
  reconcilePlayerSessions,
  recordQueueSample,
  upsertPlayers,
} from '../persist.js';
import { buildRoster } from '../roster.js';
import { A2sProbe } from './a2s-probe.js';
import { AdminCommandQueue } from './admin-command-queue.js';
import { RosterParseGuard, type RosterRead } from './roster-parse-guard.js';
import { SeedingTracker } from './seeding-tracker.js';
import { ServerEvents } from './server-events.js';
import { SquadHistory } from './squad-history.js';
import { StatusPublisher } from './status-publisher.js';
import type { SupervisorOptions, Target } from './types.js';

/** Marks the pollers' commands as the panel's own poll traffic, which the command journal leaves out. */
const POLL_META = { source: 'poll' } as const;

/** Default cadence of the light roster refresh; see {@link SupervisorOptions.rosterIntervalMs}. */
const DEFAULT_ROSTER_INTERVAL_MS = 2_000;
/** Default cadence of the server-info refresh; see {@link SupervisorOptions.infoIntervalMs}. */
const DEFAULT_INFO_INTERVAL_MS = 5_000;
/** Refresh hints arriving within this window are served by one RCON round-trip. */
const DEFAULT_HINT_DEBOUNCE_MS = 100;
/**
 * A hinted roster refresh is repeated once after this delay: Squad logs a join
 * a moment before `ListPlayers` lists the player, so the first read can miss
 * them and the second one catches them without waiting for the timer.
 */
const DEFAULT_HINT_FOLLOW_UP_MS = 1_500;

/**
 * How long the player count from `ShowServerInfo` may be used to judge a later
 * `ListPlayers` roster. The light roster refresh runs between info refreshes
 * (every few seconds), so a count older than a few of those is not a fair
 * yardstick any more and is ignored.
 */
const REPORTED_COUNT_MAX_AGE_MS = 15_000;

/**
 * How long RCON may stay unobservable before the open sessions of the server are closed at the last
 * instant the roster was seen; see {@link SupervisorOptions.sessionOutageCapMs}. All 4,144 false
 * splits measured on the dev stand reconnected within 89 s.
 */
const DEFAULT_SESSION_OUTAGE_CAP_MS = 120_000;
/** Redis key holding the ISO instant of the last roster that was reconciled into `player_sessions`. */
export function presenceObservedKey(serverId: string): string {
  return `rcon:presence:observed:${serverId}`;
}
/** Much longer than any outage cap: the age of the value decides, not whether the key exists. */
const PRESENCE_MARKER_TTL_SECONDS = 24 * 3_600;

/**
 * What one supervised server does while its RCON connection is up: the
 * roster, server-info and full-poll refreshes, the hints that trigger them
 * out of band, and the status, seeding and squad-history writes they feed.
 * `PerServerSupervisor` adds the connection lifecycle on top; it only has to
 * start and stop the timers declared here.
 */
export abstract class ServerPoller {
  protected client?: RconClient | undefined;
  protected stopped = false;
  protected pollTimer?: NodeJS.Timeout | undefined;
  protected rosterTimer?: NodeJS.Timeout | undefined;
  protected infoTimer?: NodeJS.Timeout | undefined;
  protected hintTimer?: NodeJS.Timeout | undefined;
  protected followUpTimer?: NodeJS.Timeout | undefined;
  /** Scopes requested by hints and not yet served. */
  protected readonly pendingHints = new Set<RconRefreshScope>();
  /**
   * Set while any timer or hint holds the RCON client, so they never queue
   * commands on top of each other: the client serialises `exec`, and a
   * roster refresh waiting behind a full poll would fire late and pointlessly.
   */
  protected pollInFlight = false;
  /** A full poll tick arrived while a lighter refresh held the client. */
  protected fullPollPending = false;
  protected onDisconnect?: () => void;
  protected consecutivePollFails = 0;
  protected consecutiveLowTick = 0;
  protected rosterFirstSeen = new Map<string, string>();
  // Timestamp of the previous successful ListPlayers poll on the *current*
  // connection, used by accruePlayerKitTime to compute the elapsed interval.
  // Reset to null on every (re)connect so a poll right after reconnecting
  // never accrues kit time across the disconnected gap.
  protected lastKitAccrualAt: Date | null = null;
  // Instant of the last roster reconciled into player_sessions, kept across reconnects (and, via
  // the Redis marker, across worker restarts). PRESENCE: sessions that must be closed because RCON
  // stayed unobservable are closed at this instant, so the unobserved gap is not credited as play
  // time.
  protected lastSuccessfulPollAt: Date | null = null;
  /**
   * The next reconcile is the first since RCON was last observed (a reconnect, or a worker start
   * that found sessions left open). Players missing from it left during the outage and are closed
   * at {@link lastSuccessfulPollAt}; later reconciles close at their own poll instant.
   */
  protected resumingAfterOutage = false;
  /**
   * Why the connection behind the current outage ended (`remote-close`, `explicit-close`, a dial or
   * auth error); `null` until the first connection of this process ends. Reported by
   * `rcon.sessions_resumed`.
   */
  protected lastDisconnectReason: string | null = null;
  /** Set once a roster has been reconciled by this process; separates a worker start from a redial. */
  private reconciledSinceStart = false;
  /** Instant observation was lost without any earlier roster to point at (worker start, no marker). */
  private outageSince: Date = new Date();
  /**
   * Tail of the queue that serialises every write of the session state: the reconcile of a poll
   * and {@link closeOpenSessions}. A close that ran between the reads and the insert of a
   * reconcile would be undone by that insert (reopened sessions, a rewritten marker).
   */
  private presenceQueue: Promise<void> = Promise.resolve();
  /** Closes the open sessions when an outage outlasts {@link SupervisorOptions.sessionOutageCapMs}. */
  private outageCapTimer?: NodeJS.Timeout | undefined;
  // Epoch ms of the last moment the refresh loop of the *current* connection
  // made progress: the connection coming up, or a roster refresh, server-info
  // refresh or full poll running to its end (a failed RCON exchange included —
  // the call returned, the loop is alive). Feeds the worker heartbeat gate.
  private lastProgressAt: number | null = null;
  // The player count the server itself reported in the latest ShowServerInfo,
  // the yardstick RosterParseGuard measures a parsed ListPlayers roster by.
  private reportedPlayerCount: { count: number; at: number } | null = null;
  protected readonly publisher: StatusPublisher;
  protected readonly seeding: SeedingTracker;
  protected readonly squadHistory: SquadHistory;
  private readonly parseGuard: RosterParseGuard;
  protected readonly adminQueue: AdminCommandQueue;
  protected readonly events: ServerEvents;
  private readonly a2s: A2sProbe;

  constructor(
    protected readonly target: Target,
    protected readonly opts: SupervisorOptions,
  ) {
    this.publisher = new StatusPublisher(target, opts);
    this.seeding = new SeedingTracker(target, opts);
    this.squadHistory = new SquadHistory(target, opts);
    this.parseGuard = new RosterParseGuard(target, opts);
    this.adminQueue = new AdminCommandQueue(target, opts, () => this.client);
    this.events = new ServerEvents(target, opts);
    this.a2s = new A2sProbe(target, opts);
  }

  /** The seed-layer lookup of {@link SeedingTracker}, reachable on the server object for `supervisor-layer-seed.test.ts`. */
  resolveLayerIsSeed(layerName: string | null): Promise<boolean | null> {
    return this.seeding.resolveLayerIsSeed(layerName);
  }

  /** Records that the refresh loop of this connection is alive right now. */
  protected noteProgress(): void {
    this.lastProgressAt = Date.now();
  }

  /**
   * How long the refresh loop has been silent, for the worker heartbeat gate.
   *
   * @param now - Epoch ms to measure against; defaults to the current time.
   * @returns Milliseconds since the connection came up or a refresh last ran to
   *   its end, or `null` while no RCON client is attached. A server that is down
   *   or redialling has no loop to be stuck, so it reports `null` and never
   *   counts against the worker.
   */
  loopSilenceMs(now: number = Date.now()): number | null {
    if (!this.client || this.lastProgressAt === null) return null;
    return now - this.lastProgressAt;
  }

  protected clearTimers(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
    if (this.rosterTimer) clearInterval(this.rosterTimer);
    this.rosterTimer = undefined;
    if (this.infoTimer) clearInterval(this.infoTimer);
    this.infoTimer = undefined;
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.hintTimer = undefined;
    if (this.followUpTimer) clearTimeout(this.followUpTimer);
    this.followUpTimer = undefined;
    this.pendingHints.clear();
  }

  /**
   * Asks for an out-of-band refresh because something just changed: a log
   * line announced a join, a leave or a new match, or the connection just
   * came up. Hints inside `hintDebounceMs` share one RCON round-trip; if a
   * timer holds the client, the hint waits for it rather than being dropped.
   * A roster hint is repeated once after `hintFollowUpMs` (see
   * {@link DEFAULT_HINT_FOLLOW_UP_MS}). `reason` `match.ended` /
   * `match.started` also resets squad history (see {@link SquadHistory.trackSquads}), even
   * while disconnected. Otherwise a no-op while disconnected: the connect path
   * requests a full refresh itself.
   */
  requestRefresh(scopes: RconRefreshScope[], reason?: string): void {
    this.squadHistory.noteMatchBoundary(reason);
    if (!this.client || this.stopped) return;
    for (const scope of scopes) this.pendingHints.add(scope);
    if (this.hintTimer) return;
    this.hintTimer = setTimeout(
      () => void this.drainHints(),
      this.opts.hintDebounceMs ?? DEFAULT_HINT_DEBOUNCE_MS,
    );
  }

  private async drainHints(): Promise<void> {
    this.hintTimer = undefined;
    if (!this.client || this.stopped || this.pendingHints.size === 0) return;
    if (this.pollInFlight) {
      // Busy with a timer tick; try again shortly instead of losing the hint.
      this.hintTimer = setTimeout(
        () => void this.drainHints(),
        this.opts.hintDebounceMs ?? DEFAULT_HINT_DEBOUNCE_MS,
      );
      return;
    }
    const scopes = new Set(this.pendingHints);
    this.pendingHints.clear();
    if (scopes.has('roster')) {
      await this.refreshRoster();
      if (this.followUpTimer) clearTimeout(this.followUpTimer);
      this.followUpTimer = setTimeout(() => {
        this.followUpTimer = undefined;
        void this.refreshRoster();
      }, this.opts.hintFollowUpMs ?? DEFAULT_HINT_FOLLOW_UP_MS);
    }
    if (scopes.has('info')) await this.refreshInfo();
  }

  /**
   * Refreshes only who is on the server and in which squad, every
   * `rosterIntervalMs` and on every roster hint, publishes `rcon.roster` — the
   * event the panel's live roster redraws on — and carries the new player and
   * squad counts into `rcon:status`. Apart from the rare squad lifecycle event
   * ({@link SquadHistory.trackSquads}) it deliberately does NOT touch the database, kit
   * time, seeding or A2S: those belong to the full poll, and
   * running them this often would multiply the write load for data that
   * changes once a match, not once a squad join.
   */
  protected scheduleRosterRefresh(): void {
    const interval = this.opts.rosterIntervalMs ?? DEFAULT_ROSTER_INTERVAL_MS;
    this.rosterTimer = setInterval(() => void this.refreshRoster(), interval);
  }

  /**
   * Parses one `ListPlayers` + `ListSquads` pair and says which of the two can
   * be trusted. A reply whose rows no parser pattern reads is not an empty
   * server (see {@link RosterParseGuard}): the caller keeps the last good roster,
   * squads and sessions instead of acting on a list that is empty, or missing
   * rows, because the format changed or the reply was cut short, and publishes
   * the problem in `rcon:status`.
   */
  private readRoster(rawPlayers: string, rawSquads: string): RosterRead {
    return this.parseGuard.inspect(
      parseListPlayersDetailed(rawPlayers),
      parseListSquadsDetailed(rawSquads),
      this.freshReportedPlayerCount(),
    );
  }

  /** Remembers the player count of a `ShowServerInfo` reply for the roster checks that follow it. */
  private noteReportedPlayerCount(info: SquadServerInfo | null): void {
    if (info?.player_count == null) return;
    this.reportedPlayerCount = { count: info.player_count, at: Date.now() };
  }

  private freshReportedPlayerCount(): number | null {
    const reported = this.reportedPlayerCount;
    if (!reported || Date.now() - reported.at > REPORTED_COUNT_MAX_AGE_MS) return null;
    return reported.count;
  }

  private async refreshRoster(): Promise<void> {
    if (!this.client || this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      const rawPlayers = await this.client.exec('ListPlayers', POLL_META);
      const rawSquads = await this.client.exec('ListSquads', POLL_META);
      const { players, squads, playersOk, squadsOk, problems } = this.readRoster(
        rawPlayers,
        rawSquads,
      );
      const polledAt = new Date().toISOString();
      if (playersOk) {
        const { entries, firstSeen } = buildRoster(players, this.rosterFirstSeen, polledAt);
        this.rosterFirstSeen = firstSeen;
        await this.publisher.writeRoster(entries, polledAt);
      }
      if (squadsOk) await this.publisher.writeSquads(squads, polledAt);
      if (playersOk && squadsOk) await this.squadHistory.trackSquads(squads, players, polledAt);
      if (this.client && !this.stopped) {
        await this.publisher.writeStatus('connected', {
          player_count: playersOk ? players.length : null,
          squad_count: squadsOk ? squads.length : null,
          roster_parse_error: problems,
        });
      }
    } catch (err) {
      // The full poll owns failure handling (teardown after three strikes);
      // a missed refresh only costs one frame of freshness.
      this.opts.log.debug(
        { err: (err as Error).message, serverId: this.target.serverId },
        'roster refresh failed',
      );
    } finally {
      this.noteProgress();
      this.pollInFlight = false;
      this.resumeDeferredPoll();
    }
  }

  /**
   * Refreshes map, next layer, mode, public queue and tickrate every
   * `infoIntervalMs` and on every info hint. RCON only — no database, A2S or
   * seeding; the full poll still owns those.
   */
  protected scheduleInfoRefresh(): void {
    const interval = this.opts.infoIntervalMs ?? DEFAULT_INFO_INTERVAL_MS;
    this.infoTimer = setInterval(() => {
      // Whenever this tick lines up with the roster timer's (every 10 s at the
      // defaults, every tick when the intervals are equal) the roster refresh
      // holds the client first, and a plain skip would drop the info refresh
      // each time. Waiting as a hint serves it as soon as the client is free.
      if (this.pollInFlight) this.requestRefresh(['info']);
      else void this.refreshInfo();
    }, interval);
  }

  private async refreshInfo(): Promise<void> {
    if (!this.client || this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      const rawInfo = await this.client.exec('ShowServerInfo', POLL_META);
      const rawNextMap = await this.client.exec('ShowNextMap', POLL_META).catch(() => '');
      const info = rawInfo ? parseServerInfo(rawInfo) : null;
      const nextMap = rawNextMap ? parseShowNextMap(rawNextMap) : null;
      this.parseGuard.inspectServerInfo(rawInfo, info);
      this.parseGuard.inspectNextMap(rawNextMap, nextMap !== null);
      this.noteReportedPlayerCount(info);
      if (this.client && !this.stopped) {
        await this.publisher.writeStatus('connected', {
          tickrate_rt: info?.tickrate ?? undefined,
          current_map: info?.map_name ?? undefined,
          next_level: nextMap?.level ?? undefined,
          next_layer: nextMap?.layer ?? info?.next_layer ?? undefined,
          game_mode: info?.game_mode ?? undefined,
          public_queue: info?.public_queue ?? undefined,
          licensed_server: info?.licensed_server ?? undefined,
          password_protected: info?.password_protected ?? undefined,
        });
      }
    } catch (err) {
      this.opts.log.debug(
        { err: (err as Error).message, serverId: this.target.serverId },
        'server info refresh failed',
      );
    } finally {
      this.noteProgress();
      this.pollInFlight = false;
      this.resumeDeferredPoll();
    }
  }

  private resumeDeferredPoll(): void {
    if (this.fullPollPending && !this.stopped) void this.runFullPoll();
  }

  protected schedulePoll(): void {
    const interval = this.opts.pollIntervalMs ?? 30_000;
    this.pollTimer = setInterval(() => void this.runFullPoll(), interval);
  }

  /**
   * One full poll: RCON snapshot, player upsert, kit-time accrual, sessions,
   * seeding, then an A2S probe. When a roster or info refresh holds the client
   * the poll is not dropped: it is remembered in `fullPollPending` and started
   * as soon as that refresh finishes ({@link resumeDeferredPoll}). Skipping it
   * would postpone kit-time accrual, sessions and seeding by a whole interval
   * and make the next accrual look like a missed poll.
   */
  protected async runFullPoll(): Promise<void> {
    if (!this.client) return;
    if (this.pollInFlight) {
      this.fullPollPending = true;
      return;
    }
    this.fullPollPending = false;
    this.pollInFlight = true;
    const client = this.client;
    try {
      const start = Date.now();
      const rawPlayers = await client.exec('ListPlayers', POLL_META);
      const rawSquads = await client.exec('ListSquads', POLL_META);
      const rawInfo = await client.exec('ShowServerInfo', POLL_META).catch(() => '');
      const rawNextMap = await client.exec('ShowNextMap', POLL_META).catch(() => '');
      const info = rawInfo ? parseServerInfo(rawInfo) : null;
      const nextMap = rawNextMap ? parseShowNextMap(rawNextMap) : null;
      this.parseGuard.inspectServerInfo(rawInfo, info);
      this.parseGuard.inspectNextMap(rawNextMap, nextMap !== null);
      this.noteReportedPlayerCount(info);
      const { players, squads, playersOk, squadsOk, problems } = this.readRoster(
        rawPlayers,
        rawSquads,
      );
      const pollAt = new Date();
      const polledAt = pollAt.toISOString();
      this.consecutivePollFails = 0;
      // Everything below that derives from the player list is skipped when the
      // reply was unreadable (`playersOk` false): an empty list there would
      // close every open session, accrue no kit time and report an empty
      // server. The unreadable reply itself is already logged by the guard.
      if (playersOk) {
        // A database failure must not count as an RCON failure: three of those
        // in a row close a healthy client and its admin command queue (#981).
        // The ids resolved here serve the kit-time and session steps below.
        let playerIds: ReadonlyMap<string, string> = new Map();
        try {
          playerIds = await upsertPlayers(this.opts.db, players, (player, err) =>
            this.opts.log.warn(
              { serverId: this.target.serverId, eosId: player.eos_id, err: err.message },
              'player upsert failed',
            ),
          );
        } catch (err) {
          this.opts.log.warn(
            { err: (err as Error).message, serverId: this.target.serverId },
            'player upsert failed (db); rcon connection unaffected',
          );
        }
        try {
          await accruePlayerKitTime(
            this.opts.db,
            players,
            this.lastKitAccrualAt,
            pollAt,
            this.target.serverId,
            this.opts.pollIntervalMs ?? 30_000,
            playerIds,
          );
        } catch (err) {
          this.opts.log.warn(
            { err: (err as Error).message, serverId: this.target.serverId },
            'kit-time accrual failed (db); rcon connection unaffected',
          );
        }
        this.lastKitAccrualAt = pollAt;
        const { entries, firstSeen } = buildRoster(players, this.rosterFirstSeen, polledAt);
        // The database steps above can outlast the connection that supplied this roster. Once it
        // is gone the outage cap owns the sessions (it may already have closed them), and this
        // stale roster must neither reopen them nor move the last-observed instant.
        await this.runPresenceExclusive(async () => {
          if (this.client !== client) return;
          this.rosterFirstSeen = firstSeen;
          await this.reconcileSessions(players, firstSeen, pollAt, playerIds);
          this.disarmOutageCap();
          this.resumingAfterOutage = false;
          this.lastSuccessfulPollAt = pollAt;
          await this.writePresenceMarker(pollAt);
        });
        await this.publisher.writeRoster(entries, polledAt);
      }
      if (squadsOk) await this.publisher.writeSquads(squads, polledAt);
      if (playersOk && squadsOk) await this.squadHistory.trackSquads(squads, players, polledAt);
      const pollMs = Date.now() - start;
      this.opts.log.info(
        {
          serverId: this.target.serverId,
          ms: pollMs,
          n: playersOk ? players.length : null,
          squads: squadsOk ? squads.length : null,
        },
        'poll listplayers',
      );
      if (playersOk) {
        // Count only: the full roster here made the event stream ~170 MB per
        // busy server, and no consumer reads it (the roster lives in `rcon:roster`).
        await this.events.emitEvent('rcon.players_polled', {
          player_count: players.length,
          polled_at: polledAt,
          latency_ms: Date.now() - start,
        });
      }
      // A poll still in flight when stop() ran must not write 'connected' or
      // seeding events for a supervisor already torn down (#982).
      if (this.client && !this.stopped) {
        await this.publisher.writeStatus('connected', {
          player_count: playersOk ? players.length : null,
          last_poll_at: new Date().toISOString(),
          tickrate_rt: info?.tickrate ?? undefined,
          current_map: info?.map_name ?? undefined,
          next_level: nextMap?.level ?? undefined,
          next_layer: nextMap?.layer ?? info?.next_layer ?? undefined,
          game_mode: info?.game_mode ?? undefined,
          squad_count: squadsOk ? squads.length : null,
          roster_parse_error: problems,
          // DISCORD-6 (#153): the Discord status channel renders
          // {players}x{queue}, and this cache is its only source for the queue —
          // ShowServerInfo already parses PublicQueue_I, it just was not stored.
          public_queue: info?.public_queue ?? undefined,
          licensed_server: info?.licensed_server ?? undefined,
          password_protected: info?.password_protected ?? undefined,
        });
        // Best effort, like the other presence writes: a database failure is logged and is not an
        // RCON failure (three of those in a row close a healthy client, #981).
        try {
          await recordQueueSample(
            this.opts.db,
            this.target.serverId,
            pollAt,
            info?.public_queue ?? null,
          );
        } catch (err) {
          this.opts.log.warn(
            { err: (err as Error).message, serverId: this.target.serverId },
            'queue sample failed (db); rcon connection unaffected',
          );
        }
      }

      if (typeof info?.tickrate === 'number') {
        const configured = this.target.tickrate ?? 50;
        const threshold = configured * 0.8;
        if (info.tickrate < threshold) {
          this.consecutiveLowTick++;
          if (this.consecutiveLowTick >= 3) {
            this.opts.log.warn(
              {
                serverId: this.target.serverId,
                tickrate: info.tickrate,
                threshold,
                configured,
                consecutive_low: this.consecutiveLowTick,
              },
              'performance degraded: tickrate below threshold',
            );
            await this.events.emitEvent('performance.degraded', {
              tickrate: info.tickrate,
              threshold,
              configured,
              consecutive_low: this.consecutiveLowTick,
            });
          }
        } else {
          this.consecutiveLowTick = 0;
        }
      }

      if (!this.stopped && playersOk) {
        await this.seeding.tickSeeding(players.length, info?.map_name ?? null, polledAt);
      }
    } catch (err) {
      this.consecutivePollFails += 1;
      const reason = (err as Error).message;
      this.opts.log.warn(
        { err: reason, serverId: this.target.serverId, fails: this.consecutivePollFails },
        'ListPlayers poll failed',
      );
      await this.publisher.writeStatus('connecting', {
        reason: 'poll-failed',
        last_error: reason,
        consecutive_fails: this.consecutivePollFails,
      });
      if (this.consecutivePollFails >= 3) {
        this.opts.log.warn(
          { serverId: this.target.serverId },
          'tearing down rcon client after 3 consecutive poll failures',
        );
        this.consecutivePollFails = 0;
        await this.client?.close().catch(() => undefined);
        this.client = undefined;
        this.onDisconnect?.();
      }
    } finally {
      // The A2S probe below needs no RCON client, so the roster refresh may
      // resume as soon as the RCON part of the tick is done.
      this.noteProgress();
      this.pollInFlight = false;
    }

    await this.a2s.probe();
  }

  /**
   * Reconciles `player_sessions` against this poll's roster (PRESENCE).
   * Best-effort: a presence write must never count as a poll failure and tear
   * down an otherwise healthy RCON connection.
   */
  private async reconcileSessions(
    players: RconPlayer[],
    firstSeen: Map<string, string>,
    pollAt: Date,
    playerIds: ReadonlyMap<string, string>,
  ): Promise<void> {
    if (this.stopped) return;
    const resuming = this.resumingAfterOutage;
    const origin = this.reconciledSinceStart ? 'reconnect' : 'worker-start';
    const outageMs = pollAt.getTime() - (this.lastSuccessfulPollAt ?? this.outageSince).getTime();
    try {
      const { resumed, closed } = await reconcilePlayerSessions(this.opts.db, {
        serverId: this.target.serverId,
        onlinePlayers: players,
        pollAt,
        firstSeenByEosId: firstSeen,
        mode: this.seeding.seedingState?.state === 'seeding' ? 'seed' : 'online',
        pollIntervalMs: this.opts.pollIntervalMs ?? 30_000,
        knownPlayerIds: playerIds,
        ...(this.resumingAfterOutage && this.lastSuccessfulPollAt
          ? { closedAt: this.lastSuccessfulPollAt }
          : {}),
      });
      this.reconciledSinceStart = true;
      if (resuming && resumed + closed > 0)
        await this.emitSessionsResumed({ resumed, closed, outageMs, origin });
    } catch (err) {
      this.opts.log.warn(
        { err: (err as Error).message, serverId: this.target.serverId },
        'player session reconcile failed',
      );
    }
  }

  /**
   * Reports the outcome of the first reconcile after an RCON outage or a worker restart that found
   * open sessions: `resumed` stayed open, `closed` belonged to players who left in the meantime.
   * One event per recovered outage, so the effect of #173 can be counted without reading
   * `player_sessions`. An outage that found no open session reports nothing, so a deploy over an
   * empty server leaves no event.
   *
   * `origin` tells the causes apart: `worker-start` is the first roster this process reconciled
   * (a deploy or restart; count these per server for deploys), `reconnect` is a redial inside a
   * running process (a kick, a dropped socket, a game restart). `disconnectReason` is why the last
   * connection of this process ended, or `null` when none ended yet.
   */
  private async emitSessionsResumed(outcome: {
    resumed: number;
    closed: number;
    outageMs: number;
    origin: 'worker-start' | 'reconnect';
  }): Promise<void> {
    const { resumed, closed, outageMs, origin } = outcome;
    const disconnectReason = this.lastDisconnectReason;
    this.opts.log.info(
      { serverId: this.target.serverId, resumed, closed, outageMs, origin, disconnectReason },
      'player sessions resumed after an outage',
    );
    await this.events.emitDiag({
      kind: 'rcon.sessions_resumed',
      severity: 'info',
      message: `resumed ${resumed} open player sessions, closed ${closed}, after ${outageMs} ms without a roster (${origin})`,
      payload: { resumed, closed, outageMs, origin, disconnectReason },
    });
  }

  /**
   * Picks up the presence state a previous process left behind. Called once, before the first
   * dial. The Redis marker holds the instant of the last reconciled roster:
   * - younger than the outage cap: keep the open sessions and let the first reconcile decide per
   *   player (the cap timer covers an RCON that never comes back);
   * - older than the cap: nobody was observed for too long, close every open session at the marker;
   * - missing (Redis lost, first start): keep them and accept the hard-crash behaviour, where the
   *   first reconcile closes absent players at its own poll instant.
   */
  protected async resumePresence(): Promise<void> {
    this.resumingAfterOutage = true;
    this.outageSince = new Date();
    const observedAt = await this.readPresenceMarker();
    if (observedAt) {
      this.lastSuccessfulPollAt = observedAt;
      if (Date.now() - observedAt.getTime() > this.sessionOutageCapMs()) {
        await this.closeSessionsAfterOutage();
        return;
      }
    }
    this.armOutageCap();
  }

  private sessionOutageCapMs(): number {
    return this.opts.sessionOutageCapMs ?? DEFAULT_SESSION_OUTAGE_CAP_MS;
  }

  private async readPresenceMarker(): Promise<Date | null> {
    try {
      const raw = await this.opts.redis.get(presenceObservedKey(this.target.serverId));
      const observedAt = raw ? new Date(raw) : null;
      return observedAt && !Number.isNaN(observedAt.getTime()) ? observedAt : null;
    } catch (err) {
      this.opts.log.warn(
        { err: (err as Error).message, serverId: this.target.serverId },
        'reading the presence marker failed',
      );
      return null;
    }
  }

  protected async writePresenceMarker(observedAt: Date): Promise<void> {
    try {
      await this.opts.redis.set(
        presenceObservedKey(this.target.serverId),
        observedAt.toISOString(),
        'EX',
        PRESENCE_MARKER_TTL_SECONDS,
      );
    } catch (err) {
      this.opts.log.warn(
        { err: (err as Error).message, serverId: this.target.serverId },
        'writing the presence marker failed',
      );
    }
  }

  /**
   * Starts the outage clock if it is not running. A failed redial must not restart it, so the
   * timer is armed once per outage and cleared only by a roster that was reconciled.
   */
  protected armOutageCap(): void {
    if (this.outageCapTimer || this.stopped) return;
    const closeAt = this.lastSuccessfulPollAt ?? this.outageSince;
    const remainingMs = Math.max(0, this.sessionOutageCapMs() - (Date.now() - closeAt.getTime()));
    this.outageCapTimer = setTimeout(() => {
      this.outageCapTimer = undefined;
      void this.closeSessionsAfterOutage();
    }, remainingMs);
  }

  protected disarmOutageCap(): void {
    if (this.outageCapTimer) clearTimeout(this.outageCapTimer);
    this.outageCapTimer = undefined;
  }

  /** The outage outlasted the cap: close what is still open at the last instant it was observed. */
  private async closeSessionsAfterOutage(): Promise<void> {
    await this.closeOpenSessions('outage exceeded the cap');
  }

  /**
   * Closes every open session of the server at the last instant its roster was observed (or at the
   * start of the outage, when nothing was ever observed), so the unobserved gap is not credited as
   * play time. Used for a removed target and for an outage that outlasted the cap. The roster's
   * first-seen map is dropped with the sessions so a player still online later starts a fresh one.
   */
  protected async closeOpenSessions(why: string): Promise<void> {
    await this.runPresenceExclusive(async () => {
      this.disarmOutageCap();
      const closedAt = this.lastSuccessfulPollAt ?? this.outageSince;
      this.lastSuccessfulPollAt = null;
      this.resumingAfterOutage = false;
      this.lastKitAccrualAt = null;
      this.rosterFirstSeen = new Map();
      try {
        const closed = await closeServerSessions(this.opts.db, this.target.serverId, closedAt);
        await this.opts.redis.del(presenceObservedKey(this.target.serverId)).catch(() => undefined);
        if (closed > 0) {
          this.opts.log.info(
            { serverId: this.target.serverId, closed, closedAt: closedAt.toISOString(), why },
            'closed open player sessions',
          );
          await this.events.emitDiag({
            kind: 'rcon.sessions_closed',
            severity: 'warn',
            message: `closed ${closed} open player sessions: ${why}`,
            payload: { closed, why, closed_at: closedAt.toISOString() },
          });
        }
      } catch (err) {
        this.opts.log.warn(
          { err: (err as Error).message, serverId: this.target.serverId },
          'closing open player sessions failed',
        );
      }
    });
  }

  /** Runs `task` after every earlier presence task finished; a failing task does not block the next. */
  private runPresenceExclusive(task: () => Promise<void>): Promise<void> {
    const run = this.presenceQueue.then(task);
    this.presenceQueue = run.catch(() => undefined);
    return run;
  }
}
