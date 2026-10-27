import {
  buildJournalRecord,
  journalRecordToFields,
  RCON_JOURNAL_STREAM,
  RCON_JOURNAL_STREAM_MAXLEN,
  type RconJournalEvent,
} from '@squad/shared-types';
import type Redis from 'ioredis';
import type { Logger } from 'pino';

/** How often a failing journal write is reported; the gap it leaves is otherwise silent. */
const UNAVAILABLE_WARN_INTERVAL_MS = 60_000;

/** Receives the events one server's RCON client and command queue report; see `RconClientOptions.journal`. */
export type JournalSink = (event: RconJournalEvent) => Promise<void>;

/**
 * Appends journal rows to the Redis stream {@link RCON_JOURNAL_STREAM}, from which
 * {@link runJournalFlush} inserts them into `rcon_command_journal`. The stream, not the database,
 * is written on the command path: it survives a database outage (up to its cap) and an `XADD`
 * costs a round trip to Redis the worker already makes.
 *
 * A failed write is reported at most once a minute and never thrown at a command: a journal outage
 * leaves a gap, it must not stop a kick. The kill switch `RCON_COMMAND_JOURNAL=off` is applied by
 * the caller, which then builds no writer at all.
 */
export class RedisJournalWriter {
  private lastWarnAt = 0;

  constructor(
    private readonly redis: Pick<Redis, 'xadd'>,
    private readonly log: Pick<Logger, 'warn'>,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Builds the sink of one server's connection.
   *
   * @param serverId - The server the events belong to.
   * @param password - The connection's RCON password, which no column may hold.
   */
  sinkFor(serverId: string, password: string): JournalSink {
    return async (event) => {
      const record = buildJournalRecord(serverId, event, password, this.now());
      try {
        await this.redis.xadd(
          RCON_JOURNAL_STREAM,
          'MAXLEN',
          '~',
          String(RCON_JOURNAL_STREAM_MAXLEN),
          '*',
          ...journalRecordToFields(record),
        );
      } catch (err) {
        this.reportUnavailable(serverId, err as Error);
      }
    };
  }

  private reportUnavailable(serverId: string, err: Error): void {
    if (this.now() - this.lastWarnAt < UNAVAILABLE_WARN_INTERVAL_MS) return;
    this.lastWarnAt = this.now();
    this.log.warn(
      { err: err.message, serverId },
      'rcon command journal unavailable; commands go out unrecorded',
    );
  }
}
