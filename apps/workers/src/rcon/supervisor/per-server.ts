import { type ChatInput, handleChat } from '@squad/chat-ingest';
import {
  RCON_CHAT_STREAM_MAXLEN,
  type RconChatEntry,
  type RconPause,
  rconChatStream,
} from '@squad/shared-types';
import { BoundedChain } from '@squad/worker-kit';
import { parseRconChatLine } from '../chat.js';
import { RconClient } from '../client.js';
import { parseSquadCreatedBroadcast } from '../squad-broadcast.js';
import { ServerPoller } from './server-poller.js';
import type { SupervisorOptions, Target } from './types.js';

/**
 * Chat lines that may wait behind the one being ingested. A message costs
 * several identity queries plus an insert, so a database slower than the chat
 * rate would otherwise grow the queue until the worker runs out of memory.
 */
const CHAT_QUEUE_MAX_DEPTH = 500;

/** A session this long counts as healthy: the next reconnect starts from the initial backoff again. */
const DEFAULT_STABLE_CONNECTION_MS = 60_000;

/**
 * Authenticated connections in a row that die before they count as stable before the server is
 * reported as displaced (#173): another client holds a single-connection RCON host and every
 * redial kicks it in turn.
 */
const DISPLACED_AFTER_YOUNG_CONNECTIONS = 3;

/**
 * Longest a paused supervisor goes without rewriting `rcon:status:<id>`, which expires after 300 s:
 * the `paused` state would otherwise decay to `not_polled` during a long pause.
 */
const PAUSED_STATUS_REFRESH_MS = 120_000;

/**
 * The connection lifecycle of one server: dials RCON, hands the live
 * connection to {@link ServerPoller}, and redials with backoff when it drops
 * until `stop()` is called.
 */
export class PerServerSupervisor extends ServerPoller {
  private backoffMs: number;
  /** How long a connection must stay up before the reconnect backoff starts over. */
  private readonly stableConnectionMs: number;
  /** Authenticated connections in a row that died before {@link stableConnectionMs}. */
  private youngConnections = 0;
  /**
   * Set by {@link DISPLACED_AFTER_YOUNG_CONNECTIONS} young connections, cleared as soon as a
   * connection stays up for {@link stableConnectionMs} or a dial fails outright.
   */
  private displaced = false;
  /** The in-flight `connectLoop()` call; `stop()` awaits it so a replacement supervisor never races its teardown. */
  private connectLoopPromise?: Promise<void>;
  /**
   * Resolved once, by `stop()`, and raced against both the connected-session
   * wait and the reconnect backoff sleep so `stop()` interrupts either at once
   * instead of leaving the loop pending for up to `maxBackoffMs` (#982).
   */
  private readonly stopSignal: Promise<void>;
  private resolveStopSignal!: () => void;
  /** The operator pause (#194) as last handed over by {@link setPause}; `null` when there is none. */
  private pause: RconPause | null;
  /**
   * Settles on the next {@link setPause} call and is replaced by a fresh one right then, so a loop
   * that waits on it can be woken any number of times (unlike {@link stopSignal}, which is one-shot).
   */
  private pauseWake = newWake();
  /** `set_at` of the pause the `rcon.paused` diagnostic was last raised for. */
  private announcedPauseSetAt: number | null = null;
  /** Serialises chat ingestion for this server and caps its backlog; see {@link ingestBroadcast}. */
  private readonly chatQueue = new BoundedChain(CHAT_QUEUE_MAX_DEPTH, (queued) =>
    this.opts.log.warn(
      { serverId: this.target.serverId, queued },
      'rcon chat queue full, dropping chat line',
    ),
  );

  constructor(target: Target, opts: SupervisorOptions) {
    super(target, opts);
    this.backoffMs = opts.initialBackoffMs ?? 1000;
    this.stableConnectionMs = opts.stableConnectionMs ?? DEFAULT_STABLE_CONNECTION_MS;
    this.pause = target.pause ?? null;
    this.stopSignal = new Promise((resolve) => {
      this.resolveStopSignal = resolve;
    });
  }

  async start(): Promise<void> {
    await this.seeding.loadPriorSeedingState();
    await this.squadHistory.loadPriorCrowns();
    await this.resumePresence();
    this.connectLoopPromise = this.connectLoop().catch((err) =>
      this.opts.log.error(
        { err: (err as Error).message, serverId: this.target.serverId },
        'supervisor failed',
      ),
    );
  }

  /**
   * Stops the supervisor and waits for its teardown.
   *
   * @param options.closeSessions - Close the server's open player sessions. Only for a target that
   *   was removed: nothing will poll its sessions shut afterwards. A worker shutdown or an endpoint
   *   redial leaves them open, because the players did not leave the game: the next supervisor of
   *   the server (this process's replacement) reconciles them against its first roster, bounded by
   *   the outage cap (see {@link SupervisorOptions.sessionOutageCapMs}).
   */
  async stop(options: { closeSessions?: boolean } = {}): Promise<void> {
    this.stopped = true;
    // Wakes connectLoop at once, whether it holds a live session or sleeps in
    // backoff, and waits for its own teardown (the 'disconnected' status).
    // Otherwise a caller that reconciles by starting a
    // fresh supervisor for the same server could see this one's late
    // 'disconnected' write overwrite the new 'connected' one (#982).
    this.resolveStopSignal();
    await this.connectLoopPromise?.catch(() => undefined);
    // No-ops on the ordinary path (the loop's finally already did this); the
    // net for stop() before start() ever ran the loop.
    this.clearTimers();
    this.disarmOutageCap();
    await this.adminQueue.stop();
    await this.client?.close().catch(() => undefined);
    this.client = undefined;
    // A poll still in flight when stop() was called can reopen sessions right after the loop's
    // teardown; closing here, after `stopped` has blocked further reconciles, leaves a removed
    // server with nothing open and nothing left to poll it shut.
    if (options.closeSessions) await this.closeOpenSessions('target removed');
  }

  /**
   * Applies the operator pause read by the reconcile pass (#194). A pause that starts while a
   * connection is up ends that connection through the ordinary disconnect path (sessions stay open
   * and the outage cap decides, as for any other drop); one that ends, by lifting or by the
   * deadline, makes the loop dial again from the initial backoff. Setting the pause already in
   * force is a no-op, and it never goes through {@link stop}, which is one-shot.
   *
   * @param next - The pause now in force, or `null` for none.
   */
  setPause(next: RconPause | null): void {
    if (next?.until === this.pause?.until && next?.set_at === this.pause?.set_at) return;
    this.pause = next;
    const wake = this.pauseWake;
    this.pauseWake = newWake();
    wake.resolve();
    if (this.activePause()) this.onDisconnect?.();
  }

  /** The pause that has not reached its deadline yet. */
  private activePause(now: number = Date.now()): RconPause | null {
    return this.pause && this.pause.until > now ? this.pause : null;
  }

  /**
   * Holds the supervisor still, with no connection and no timers, until the pause is lifted, its
   * deadline passes or `stop()` is called, then readies the next dial: the backoff and the run of
   * young connections start over, because the connection that follows is a deliberate return and
   * not a retry. Publishes `paused` (instead of `connecting`, so the panel does not flicker to a
   * reconnect on a deploy during a pause) and refreshes it before its Redis key expires.
   */
  private async holdForPause(first: RconPause): Promise<void> {
    if (this.announcedPauseSetAt !== first.set_at) {
      this.announcedPauseSetAt = first.set_at;
      await this.events.emitDiag({
        kind: 'rcon.paused',
        severity: 'info',
        message: `rcon paused until ${new Date(first.until).toISOString()}`,
        payload: {
          until: new Date(first.until).toISOString(),
          by_player_id: first.by_player_id,
          reason: first.reason,
        },
      });
    }
    for (let pause = this.activePause(); pause && !this.stopped; pause = this.activePause()) {
      const woken = this.pauseWake.promise;
      await this.publisher.writeStatus('paused', {
        until: new Date(pause.until).toISOString(),
        by_player_id: pause.by_player_id,
        by_name: pause.by_name,
        reason: pause.reason,
      });
      await this.sleepOrWake(Math.min(pause.until - Date.now(), PAUSED_STATUS_REFRESH_MS), woken);
    }
    if (this.stopped) {
      await this.publisher.writeStatus('disconnected', { reason: 'supervisor-stopped' });
      return;
    }
    this.backoffMs = this.opts.initialBackoffMs ?? 1000;
    this.endYoungConnectionRun('pause ended');
    this.announcedPauseSetAt = null;
    await this.events.emitDiag({
      kind: 'rcon.resumed',
      severity: 'info',
      message: 'rcon pause ended; dialling again',
      payload: {},
    });
  }

  /**
   * Handle one unsolicited RCON packet.
   *
   * A squad-creation notice is queued for the next roster refresh, which dates
   * the new squad by it (see {@link SquadHistory.trackSquads}). Squad delivers in-game chat
   * only this way (it is not in SquadGame.log), so this is the sole live-chat
   * producer for a running server. Other broadcasts (admin camera, kicks)
   * parse to null and are ignored.
   *
   * Chat ingestion is queued rather than fired off per packet: each message
   * costs several identity queries plus an insert, and a chat flood would
   * otherwise open them all at once and let the archive rows land out of
   * order. The queue is per server and never awaited by the caller, so a slow
   * database cannot stall the socket's read loop or the poll timers. It holds at
   * most `CHAT_QUEUE_MAX_DEPTH` lines; beyond that the newest line is dropped
   * with a warning instead of growing memory without bound.
   */
  private ingestBroadcast(body: string): void {
    const receivedAt = new Date().toISOString();
    const squadCreated = parseSquadCreatedBroadcast(body, receivedAt);
    if (squadCreated) {
      this.squadHistory.queueBroadcast(squadCreated);
      return;
    }
    const chat = parseRconChatLine(body, receivedAt);
    if (!chat) return;
    this.chatQueue.enqueue(
      async () => {
        await this.publishChatFeed(chat);
        await handleChat(
          this.opts.db,
          this.opts.redis,
          {
            serverId: this.target.serverId,
            chat,
            source: 'rcon',
            onArchiveError: (err) =>
              this.opts.log.warn(
                { err: err.message, serverId: this.target.serverId },
                'rcon chat archive insert failed',
              ),
            onPublishError: (err) =>
              this.opts.log.warn(
                { err: err.message, serverId: this.target.serverId },
                'rcon chat live publish failed',
              ),
            onFlagError: (err) =>
              this.opts.log.warn(
                { err: err.message, serverId: this.target.serverId },
                'rcon chat flag detection failed',
              ),
            playerIds: this.opts.playerIds,
          },
          this.opts.chatFlagDetector ?? null,
        );
      },
      (err) =>
        this.opts.log.warn(
          { err: (err as Error).message, serverId: this.target.serverId },
          'rcon chat ingest failed',
        ),
    );
  }

  /**
   * Hands one chat line to worker-log-ingest, which owns everything that reacts
   * to chat: `!stats` / `!rules` / `!report` answers, `chat_keyword`
   * automations and report records (#2). Squad never writes chat to the log, so
   * without this feed none of them can fire. Best-effort and independent of the
   * archive insert: a failure here costs the reactions to one line, never its
   * archive row, and the reverse.
   */
  private async publishChatFeed(chat: ChatInput): Promise<void> {
    const entry: RconChatEntry = {
      v: 1,
      ts: chat.ts,
      channel: chat.channel,
      eos_id: chat.eosId,
      steam_id64: chat.steamId64,
      player_name: chat.playerName,
      message: chat.message,
    };
    try {
      await this.opts.redis.xadd(
        rconChatStream(this.target.serverId),
        'MAXLEN',
        '~',
        String(RCON_CHAT_STREAM_MAXLEN),
        '*',
        'entry',
        JSON.stringify(entry),
      );
    } catch (err) {
      this.opts.log.warn(
        { err: (err as Error).message, serverId: this.target.serverId },
        'rcon chat feed publish failed',
      );
    }
  }

  /**
   * Ends the run of young connections and any displacement episode. Called when a connection has
   * stayed up for {@link stableConnectionMs} (at that moment, not when it later dies) and when a
   * dial fails outright: a refused or timed-out dial means the server is not simply being contested
   * by another client, so the next three young connections start a new count.
   */
  private endYoungConnectionRun(why: string): void {
    this.youngConnections = 0;
    if (!this.displaced) return;
    this.displaced = false;
    this.opts.log.info({ serverId: this.target.serverId, why }, 'rcon displacement ended');
  }

  /**
   * Counts a connection that authenticated and died young. The third in a row raises one
   * `rcon.displaced` diagnostic and silences the per-cycle reconnect warnings; redialling goes on,
   * because dropping the monitoring of a server another client happens to use would be worse.
   */
  private async noteYoungConnection(): Promise<void> {
    this.youngConnections += 1;
    if (this.displaced || this.youngConnections < DISPLACED_AFTER_YOUNG_CONNECTIONS) return;
    this.displaced = true;
    this.opts.log.warn(
      { serverId: this.target.serverId, youngConnections: this.youngConnections },
      'rcon connections keep dying young; another client probably holds the connection',
    );
    await this.events.emitDiag({
      kind: 'rcon.displaced',
      severity: 'warn',
      message: `${this.youngConnections} rcon connections in a row died within ${this.stableConnectionMs} ms`,
      payload: {
        host: this.target.host,
        port: this.target.port,
        youngConnections: this.youngConnections,
        stableConnectionMs: this.stableConnectionMs,
      },
    });
  }

  /** Sleeps `ms`, or returns once `stop()` fires; the timer never outlives the call. */
  private async sleepOrStop(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
        this.stopSignal,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Sleeps `ms`, or returns once `stop()` fires or `woken` settles; the timer never outlives the call. */
  private async sleepOrWake(ms: number, woken: Promise<void>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(ms, 0));
        }),
        this.stopSignal,
        woken,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async connectLoop(): Promise<void> {
    while (!this.stopped) {
      const paused = this.activePause();
      if (paused) {
        await this.holdForPause(paused);
        continue;
      }
      let lastDisconnectReason: string | undefined;
      let connectedAt: number | null = null;
      let stableTimer: NodeJS.Timeout | undefined;
      let reachedStable = false;
      try {
        await this.publisher.writeStatus('connecting', { backoffMs: this.backoffMs });
        const disconnected = new Promise<void>((resolve) => {
          this.onDisconnect = resolve;
        });
        this.client = new RconClient({
          host: this.target.host,
          port: this.target.port,
          password: this.target.password,
          refuseRestrictedAddresses: this.target.refuseRestrictedAddresses,
          privateHostAllowlist: this.target.privateHostAllowlist,
          journal: this.opts.journal?.sinkFor(this.target.serverId, this.target.password),
          log: this.opts.log.child({ serverId: this.target.serverId }),
          onDisconnect: (reason) => {
            // A displaced server is redialled every few seconds; one warning per cycle is noise.
            const level = this.displaced ? 'debug' : 'warn';
            this.opts.log[level](
              { serverId: this.target.serverId, reason },
              'rcon client disconnected',
            );
            lastDisconnectReason = reason;
            this.onDisconnect?.();
          },
          onBroadcast: (body) => this.ingestBroadcast(body),
        });
        await this.client.connect();
        this.opts.log.info(
          {
            serverId: this.target.serverId,
            host: this.target.host,
            port: this.target.port,
          },
          'connect: rcon authenticated',
        );
        connectedAt = Date.now();
        stableTimer = setTimeout(() => {
          reachedStable = true;
          this.endYoungConnectionRun('connection stayed up');
        }, this.stableConnectionMs);
        this.noteProgress();
        this.lastKitAccrualAt = null;
        // Squads may have changed while the connection was down: the first
        // refresh on this connection is a baseline, never a burst of events.
        this.squadHistory.resetBaseline();
        await this.events.emitEvent('rcon.connected', {});
        await this.events.emitDiag({
          kind: 'rcon.connected',
          severity: 'info',
          message: `rcon connected ${this.target.host}:${this.target.port}`,
          payload: { host: this.target.host, port: this.target.port },
        });
        await this.publisher.writeStatus('connected');
        await this.adminQueue.start();
        this.schedulePoll();
        this.scheduleRosterRefresh();
        this.scheduleInfoRefresh();
        // Fill the roster and server info right away instead of leaving the
        // panel empty until the first timer tick.
        this.requestRefresh(['roster', 'info']);
        // Reconcile the sessions now instead of after the 30 s poll timer: a connection that dies
        // young still settles who stayed, and the gap after a reconnect is bounded by the dial.
        void this.runFullPoll();
        // The stop signal replaces a per-connection 1s polling interval that
        // was never cleared on an ordinary disconnect and leaked one timer per
        // reconnect (#983).
        await Promise.race([disconnected, this.stopSignal]);
      } catch (err) {
        const msg = (err as Error).message;
        this.opts.log.warn(
          {
            err: msg,
            serverId: this.target.serverId,
            backoffMs: this.backoffMs,
          },
          'rcon connect failed',
        );
        this.opts.log.warn(
          {
            serverId: this.target.serverId,
            backoffMs: this.backoffMs,
          },
          `reconnect in ${this.backoffMs}ms`,
        );
        if (msg === 'rcon auth rejected' || msg === 'rcon auth timeout') {
          await this.events.emitDiag({
            kind: 'rcon.auth_failed',
            severity: 'error',
            message: 'rcon auth failed',
            payload: { host: this.target.host, port: this.target.port, err: msg },
          });
        }
        lastDisconnectReason = msg;
      } finally {
        lastDisconnectReason ??= this.activePause() ? 'paused by operator' : undefined;
        clearTimeout(stableTimer);
        this.clearTimers();
        await this.adminQueue.stop();
        const dropped = this.client
          ? { connection_id: this.client.connectionId, last_commands: this.client.recentCommands() }
          : {};
        await this.client?.close().catch(() => undefined);
        this.client = undefined;
        // Losing the socket is no proof that anyone left the game: the sessions stay open and the
        // first roster after the reconnect decides per player. Kit time is never accrued across
        // the gap, and the outage cap closes the sessions when RCON does not come back.
        this.lastKitAccrualAt = null;
        this.lastDisconnectReason = lastDisconnectReason ?? 'unknown';
        this.resumingAfterOutage = true;
        this.armOutageCap();
        await this.events.emitEvent('rcon.disconnected', {});
        await this.events.emitDiag({
          kind: 'rcon.disconnected',
          severity: 'warn',
          message: `rcon disconnected: ${lastDisconnectReason ?? 'unknown'}`,
          payload: {
            host: this.target.host,
            port: this.target.port,
            reason: lastDisconnectReason ?? 'unknown',
            ...dropped,
          },
        });
      }
      if (!this.stopped && this.activePause()) continue;
      if (!this.stopped) {
        // Authenticating proves nothing about a session: a server that accepts
        // auth and then drops us (failing polls, restart loop) would reset the
        // backoff on every cycle and be redialled about once a second. Only a
        // session that stayed up for stableConnectionMs earns a fresh backoff.
        if (connectedAt === null) {
          this.endYoungConnectionRun('dial failed');
        } else if (reachedStable || Date.now() - connectedAt >= this.stableConnectionMs) {
          this.backoffMs = this.opts.initialBackoffMs ?? 1000;
          this.endYoungConnectionRun('connection stayed up');
        } else {
          await this.noteYoungConnection();
        }
        // Stay in 'connecting' (not 'disconnected') during backoff so the
        // panel UI shows the amber dot continuously instead of flashing red
        // between retries. Retry attempts are expected transient.
        await this.publisher.writeStatus('connecting', {
          backoffMs: this.backoffMs,
          reason: 'reconnect-backoff',
        });
        if (!this.displaced) {
          await this.events.emitDiag({
            kind: 'rcon.reconnect_attempt',
            severity: 'warn',
            message: `reconnect in ${this.backoffMs}ms`,
            payload: {
              host: this.target.host,
              port: this.target.port,
              backoffMs: this.backoffMs,
            },
          });
        }
        await this.sleepOrStop(this.backoffMs);
        this.backoffMs = Math.min(this.backoffMs * 2, this.opts.maxBackoffMs ?? 60_000);
      } else {
        await this.publisher.writeStatus('disconnected', { reason: 'supervisor-stopped' });
      }
    }
  }
}

/** A promise with its resolver, for a signal that is re-armed after each use. */
function newWake(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
