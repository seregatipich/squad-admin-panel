import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { createConnection, isIP, type LookupFunction, type Socket } from 'node:net';
import {
  type HostCidr,
  isPrivateHostAllowed,
  isRconPollTraffic,
  isRestrictedNetworkHost,
  type RconJournalEvent,
} from '@squad/shared-types';
import type { Logger } from 'pino';
import { refuseResolvedAddresses } from './address-guard.js';
import { type PollRollupRow, PollRollups } from './poll-rollup.js';
import {
  encodePacket,
  type RconPacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_CHAT_VALUE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from './protocol.js';

/** Who a command is sent for, handed to {@link RconClient.exec} so the journal can attribute it. */
export interface ExecMeta {
  /** The queue request this command executes; `null`/omitted for traffic outside the queue. */
  requestId?: string | null;
  /** `poll`, `keepalive` or the stream entry's source; `unknown` when a caller names none. */
  source?: string;
  actorPlayerId?: string | null;
}

/** One command of {@link RconClient.recentCommands}: what went out on this connection and how it ended. */
export interface RecentCommand {
  /** ISO timestamp of the write. */
  at: string;
  /** The command name only, never its arguments. */
  verb: string;
  source: string;
  requestId: string | null;
  /** `sent` while it is in flight, then the terminal phase. */
  phase: RconJournalEvent['phase'];
}

/** How many commands {@link RconClient.recentCommands} keeps. */
const RECENT_COMMANDS_KEPT = 10;

/** Source of the idle keepalive, which the journal leaves out like the pollers' own commands. */
const KEEPALIVE_SOURCE = 'keepalive';

/** Longest the write-ahead record may hold up a command before it goes out without one. */
const JOURNAL_SENT_TIMEOUT_MS = 250;

export interface RconClientOptions {
  host: string;
  port: number;
  password: string;
  log: Logger;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
  keepaliveMs?: number;
  onDisconnect?: (reason: 'remote-close' | 'explicit-close') => void;
  /**
   * Refuse to dial a loopback, link-local or otherwise restricted address
   * (`isRestrictedNetworkHost`), checked on the literal host and on every
   * address DNS returns for it — the connection uses exactly the checked
   * address, so a rebinding resolver cannot swap in 127.0.0.1 afterwards.
   * Set for operator-supplied hosts (external servers, #30 finding #333);
   * panel-hosted containers are legitimately reached on loopback.
   */
  refuseRestrictedAddresses?: boolean | undefined;
  /**
   * Private LAN ranges an external server may live in
   * (`EXTERNAL_HOST_PRIVATE_ALLOWLIST`, finding #333). Applies only together
   * with `refuseRestrictedAddresses`, to the literal host and to every
   * resolved address. `undefined`/`null` leaves every private range reachable.
   */
  privateHostAllowlist?: readonly HostCidr[] | null | undefined;
  /** Resolver for the restricted-address guard; defaults to `dns.lookup`. Tests pass a stub. */
  dnsLookup?: DnsLookup;
  /**
   * Called with the raw body of every unsolicited broadcast packet Squad
   * pushes (chat, admin camera, squad creation, kicks). Interleaved with
   * command responses, so it must not block; exceptions are logged and
   * swallowed rather than tearing down the socket.
   */
  onBroadcast?: (body: string) => void;
  /**
   * Receives the events of the commands that go out over this connection. The panel's own polls
   * (see `isRconPollTraffic`) are counted instead: one `rollup` event per verb and minute, plus a
   * full terminal event for every failed poll and for the first poll of the connection. For any
   * other command: a `sent` event immediately before the first socket write (the
   * write-ahead record that answers "what was in flight"), then a terminal one (`replied`,
   * `timeout`, `socket_closed`, `client_closed`), or a single `refused` event when the command
   * cannot be written. The `sent` event is awaited for at most 250 ms and a failing sink never
   * blocks or fails a command; the terminal events are fire-and-forget. The client imports
   * neither a database nor Redis: the sink owns that.
   */
  journal?: ((event: RconJournalEvent) => Promise<void>) | undefined;
}

/** The resolver `net.connect` consults; `dns.lookup` unless a test substitutes a stub. */
type DnsLookup = typeof lookup;

/**
 * `dns.lookup` that fails with an error instead of returning an address the
 * panel must not dial: a restricted one, or a private one outside
 * `privateHostAllowlist`. Handles both the single-address and the `all: true`
 * (happy-eyeballs) callback shapes `net.connect` may ask for, and refuses the
 * whole answer when any of its addresses is refused. `net.connect` dials the
 * address this callback returns, so there is no second resolution a rebinding
 * resolver could answer differently.
 */
function makeRestrictedAddressLookup(
  privateHostAllowlist: readonly HostCidr[] | null,
  resolve: DnsLookup,
): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, options, (err, address, family) => {
      if (err) {
        callback(err, address, family);
        return;
      }
      const addresses = Array.isArray(address) ? address.map((entry) => entry.address) : [address];
      const refusal = refuseResolvedAddresses(addresses, privateHostAllowlist);
      if (refusal !== null) {
        const reason =
          refusal === 'restricted'
            ? 'resolves to a restricted address'
            : 'resolves to a private address outside the allowlist';
        callback(
          Object.assign(new Error(`rcon host ${hostname} ${reason}`), { code: 'ERESTRICTED' }),
          address,
          family,
        );
        return;
      }
      callback(null, address, family);
    });
  };
}

interface PendingCommand {
  id: number;
  probeId: number;
  chunks: string[];
  resolve: (value: string) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout | undefined;
}

export class RconClient {
  private socket?: Socket | undefined;
  private readonly stream = new RconPacketStream();
  private nextId = 1000;
  private readonly pending = new Map<number, PendingCommand>();
  private keepaliveTimer?: NodeJS.Timeout | undefined;
  private closed = false;
  private lastCommandAt = 0;
  private readonly pollRollups = new PollRollups();
  private firstPollRecorded = false;
  private readonly recent: RecentCommand[] = [];
  /** Names this socket in every journal row and in the `rcon.disconnected` diagnostic. */
  readonly connectionId = randomUUID();
  private execQueue: Promise<void> = Promise.resolve();

  constructor(private readonly opts: RconClientOptions) {}

  /**
   * Opens the socket and authenticates.
   *
   * @throws when the password contains CR, LF or NUL — it is written verbatim
   *   as the SERVERDATA_AUTH body, so a line break would smuggle commands into
   *   any line-based service (e.g. the host's Redis) the target points at (#34).
   *   The check runs before dialling, so such a password never leaves the process.
   */
  async connect(): Promise<void> {
    if (this.socket) return;
    if (/[\r\n\0]/.test(this.opts.password)) {
      throw new Error('rcon password contains a line break or NUL; refusing to send it');
    }
    this.closed = false;
    const refuse = this.opts.refuseRestrictedAddresses === true;
    if (refuse && isIP(this.opts.host) !== 0 && isRestrictedNetworkHost(this.opts.host)) {
      throw new Error(`rcon host ${this.opts.host} is a restricted address`);
    }
    const privateHostAllowlist = this.opts.privateHostAllowlist ?? null;
    if (refuse && !isPrivateHostAllowed(this.opts.host, privateHostAllowlist)) {
      throw new Error(`rcon host ${this.opts.host} is a private address outside the allowlist`);
    }
    await new Promise<void>((resolve, reject) => {
      const sock = createConnection({
        host: this.opts.host,
        port: this.opts.port,
        ...(refuse
          ? {
              lookup: makeRestrictedAddressLookup(
                privateHostAllowlist,
                this.opts.dnsLookup ?? lookup,
              ),
            }
          : {}),
      });
      const timeout = setTimeout(() => {
        sock.destroy();
        reject(new Error('rcon connect timeout'));
      }, this.opts.connectTimeoutMs ?? 5000);
      sock.once('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
      sock.once('connect', () => {
        clearTimeout(timeout);
        this.socket = sock;
        this.attach(sock);
        resolve();
      });
    });
    await this.authenticate();
    this.keepalive();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.flushPollRollups();
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error('rcon closed'));
    }
    this.pending.clear();
    this.socket?.destroy();
    this.socket = undefined;
  }

  /**
   * Runs one command and resolves with the game's reply.
   *
   * @param command - The command line.
   * @param meta - Who the command is sent for; only used by the journal.
   */
  async exec(command: string, meta: ExecMeta = {}): Promise<string> {
    const run = this.execQueue.then(() => this.execNow(command, meta));
    this.execQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return await run;
  }

  private async execNow(command: string, meta: ExecMeta): Promise<string> {
    const source = meta.source ?? 'unknown';
    const poll = this.opts.journal !== undefined && isRconPollTraffic(command, source);
    const journaled = this.opts.journal !== undefined && !poll;
    const event = (phase: RconJournalEvent['phase']): RconJournalEvent => ({
      phase,
      command,
      requestId: meta.requestId ?? null,
      source,
      actorPlayerId: meta.actorPlayerId ?? null,
      connectionId: this.connectionId,
    });
    if (this.closed || !this.socket) {
      if (journaled) {
        this.record({
          ...event('refused'),
          reason: this.closed ? 'client_closed' : 'not_connected',
        });
        this.remember(command, source, meta.requestId ?? null, 'refused');
      }
      throw new Error(this.closed ? 'rcon client closed' : 'rcon not connected');
    }
    this.lastCommandAt = Date.now();
    const id = ++this.nextId;
    const probeId = ++this.nextId;
    const recent = journaled
      ? this.remember(command, source, meta.requestId ?? null, 'sent')
      : undefined;
    if (journaled) await this.recordBeforeWrite(event('sent'));
    const startedAt = Date.now();

    const run = new Promise<string>((resolve, reject) => {
      const pending: PendingCommand = { id, probeId, chunks: [], resolve, reject };
      pending.timer = setTimeout(() => {
        this.pending.delete(probeId);
        this.pending.delete(id);
        // The error reaches HTTP clients (`detail`) and the diagnostic stream, so it names the verb
        // only: the arguments hold player ids and free text.
        reject(new Error(`rcon exec timeout: ${command.split(' ', 1)[0]}`));
      }, this.opts.commandTimeoutMs ?? 10_000);
      this.pending.set(probeId, pending);
      // The real command and an empty follow-up probe. We wait for the probe's
      // response to know we've drained every chunk of the real command.
      this.socket?.write(encodePacket({ id, type: SERVERDATA_EXECCOMMAND, body: command }));
      this.socket?.write(encodePacket({ id: probeId, type: SERVERDATA_EXECCOMMAND, body: '' }));
    });
    if (poll) return await this.finishPoll(run, command, source, event, startedAt);
    if (!journaled) return await run;
    try {
      const reply = await run;
      this.record({ ...event('replied'), reply, durationMs: Date.now() - startedAt });
      if (recent) recent.phase = 'replied';
      return reply;
    } catch (err) {
      const phase = terminalPhaseOf(err);
      this.record({ ...event(phase), durationMs: Date.now() - startedAt });
      if (recent) recent.phase = phase;
      throw err;
    }
  }

  /**
   * Waits for one of the panel's own polls and counts it. A poll gets a row of its own only when it
   * fails and for the first one of the connection; every other poll is only counted, see
   * {@link PollRollups}.
   */
  private async finishPoll(
    run: Promise<string>,
    command: string,
    source: string,
    event: (phase: RconJournalEvent['phase']) => RconJournalEvent,
    startedAt: number,
  ): Promise<string> {
    const verb = verbOf(command);
    try {
      const reply = await run;
      const durationMs = Date.now() - startedAt;
      if (!this.firstPollRecorded) {
        this.firstPollRecorded = true;
        this.record({ ...event('replied'), reply, durationMs });
      }
      this.countPoll(verb, source, durationMs, false);
      return reply;
    } catch (err) {
      const phase = terminalPhaseOf(err);
      const durationMs = Date.now() - startedAt;
      this.record({ ...event(phase), durationMs });
      this.remember(command, source, null, phase);
      this.countPoll(verb, source, durationMs, true);
      throw err;
    }
  }

  private countPoll(verb: string, source: string, durationMs: number, failed: boolean): void {
    this.writeRollups(this.pollRollups.add(verb, source, durationMs, failed));
    // A poll that ends because the connection did is counted after close() flushed its buckets.
    if (this.closed || !this.socket) this.flushPollRollups();
  }

  private flushPollRollups(): void {
    this.writeRollups(this.pollRollups.drain());
  }

  private writeRollups(rows: PollRollupRow[]): void {
    for (const row of rows) {
      this.record({
        phase: 'rollup',
        command: row.verb,
        requestId: null,
        source: row.source,
        actorPlayerId: null,
        connectionId: this.connectionId,
        at: row.minuteStart,
        durationMs: row.p95DurationMs,
        rollup: { count: row.count, errors: row.errors, maxDurationMs: row.maxDurationMs },
      });
    }
  }

  /**
   * The last commands this connection sent that the journal also holds as rows of their own (not
   * the panel's successful polls), oldest first. The supervisor puts them in the
   * `rcon.disconnected` diagnostic, so a dropped connection says what was in flight when it dropped.
   */
  recentCommands(): RecentCommand[] {
    return this.recent.map((entry) => ({ ...entry }));
  }

  private remember(
    command: string,
    source: string,
    requestId: string | null,
    phase: RconJournalEvent['phase'],
  ): RecentCommand {
    const entry: RecentCommand = {
      at: new Date().toISOString(),
      verb: verbOf(command),
      source,
      requestId,
      phase,
    };
    this.recent.push(entry);
    if (this.recent.length > RECENT_COMMANDS_KEPT) this.recent.shift();
    return entry;
  }

  /**
   * Hands the write-ahead event to the journal and waits for it for at most
   * {@link JOURNAL_SENT_TIMEOUT_MS}: a journal outage must never hold up a kick. A sink that
   * fails or is slow only leaves a gap.
   */
  private async recordBeforeWrite(event: RconJournalEvent): Promise<void> {
    const write = this.opts.journal?.(event).catch(() => undefined);
    if (!write) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        write,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, JOURNAL_SENT_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Fire-and-forget journal write for the events that follow the socket write. */
  private record(event: RconJournalEvent): void {
    void this.opts.journal?.(event).catch(() => undefined);
  }

  private attach(sock: Socket): void {
    sock.on('data', (chunk: Buffer) => {
      try {
        const packets = this.stream.push(chunk);
        for (const p of packets) this.handlePacket(p);
      } catch (err) {
        this.opts.log.error({ err: (err as Error).message }, 'rcon decode error');
        this.close().catch(() => undefined);
      }
    });
    sock.on('close', () => {
      const wasClosed = this.closed;
      if (!wasClosed) {
        this.opts.log.warn('rcon socket closed');
      }
      this.flushPollRollups();
      for (const [, p] of this.pending) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(new Error('rcon socket closed'));
      }
      this.pending.clear();
      this.socket = undefined;
      if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = undefined;
      this.opts.onDisconnect?.(wasClosed ? 'explicit-close' : 'remote-close');
    });
    sock.on('error', (err) => {
      this.opts.log.warn({ err: err.message }, 'rcon socket error');
    });
  }

  private authenticate(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const authId = ++this.nextId;
      const timer = setTimeout(() => reject(new Error('rcon auth timeout')), 5000);

      const onPacket = (p: RconPacket) => {
        if (p.type === 2 && p.id === authId) {
          // SERVERDATA_AUTH_RESPONSE with our id = success; -1 = failure
          clearTimeout(timer);
          this.packetHandler = null;
          resolve();
        } else if (p.type === 2 && p.id === -1) {
          clearTimeout(timer);
          this.packetHandler = null;
          reject(new Error('rcon auth rejected'));
        }
        // ignore empty SERVERDATA_RESPONSE_VALUE that Squad sends before auth response
      };
      this.packetHandler = onPacket;
      this.socket?.write(
        encodePacket({ id: authId, type: SERVERDATA_AUTH, body: this.opts.password }),
      );
    });
  }

  private packetHandler: ((p: RconPacket) => void) | null = null;

  private handlePacket(p: RconPacket): void {
    if (this.packetHandler) {
      this.packetHandler(p);
      return;
    }
    if (p.type === SERVERDATA_CHAT_VALUE) {
      try {
        this.opts.onBroadcast?.(p.body);
      } catch (err) {
        this.opts.log.warn({ err: (err as Error).message }, 'rcon broadcast handler failed');
      }
      return;
    }
    if (p.type !== SERVERDATA_RESPONSE_VALUE) return;

    // Find the command that owns this id.
    for (const [probeId, pending] of this.pending) {
      if (p.id === probeId) {
        // probe echo: resolve the accumulated body
        this.pending.delete(probeId);
        if (pending.timer) clearTimeout(pending.timer);
        pending.resolve(pending.chunks.join(''));
        return;
      }
      if (p.id === pending.id) {
        pending.chunks.push(p.body);
        return;
      }
    }
  }

  private keepalive(): void {
    const interval = this.opts.keepaliveMs ?? 90_000;
    this.keepaliveTimer = setInterval(() => {
      if (!this.socket) return;
      // Any command already keeps the connection alive; only an idle one needs the ping.
      if (Date.now() - this.lastCommandAt < interval) return;
      this.exec('ShowServerInfo', { source: KEEPALIVE_SOURCE }).catch((err) =>
        this.opts.log.warn({ err: (err as Error).message }, 'keepalive failed'),
      );
    }, interval);
  }
}

function verbOf(command: string): string {
  return command.trim().split(/\s+/, 1)[0] as string;
}

/**
 * The terminal journal phase of a command that failed after it was written. `rcon closed` (thrown
 * by `close()`) and `rcon socket closed` leave it unknown whether the game ran the command; the
 * pre-write failures never get here.
 */
function terminalPhaseOf(err: unknown): RconJournalEvent['phase'] {
  const message = err instanceof Error ? err.message : '';
  if (message.startsWith('rcon exec timeout')) return 'timeout';
  if (message === 'rcon closed') return 'client_closed';
  return 'socket_closed';
}
