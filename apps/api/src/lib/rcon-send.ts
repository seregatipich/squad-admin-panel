import { createConnection } from 'node:net';
import type { RconJournalEvent } from '@squad/shared-types';

const SERVERDATA_AUTH = 3;
const SERVERDATA_AUTH_RESPONSE = 2;
const SERVERDATA_EXECCOMMAND = 2;
const SERVERDATA_RESPONSE_VALUE = 0;

function encodePacket(id: number, type: number, body: string): Buffer {
  const payload = Buffer.from(body, 'utf-8');
  const buf = Buffer.alloc(4 + 4 + payload.byteLength + 2);
  buf.writeInt32LE(id, 0);
  buf.writeInt32LE(type, 4);
  payload.copy(buf, 8);
  const header = Buffer.alloc(4);
  header.writeInt32LE(buf.byteLength, 0);
  return Buffer.concat([header, buf]);
}

/** Smallest legal packet body: id + type + two NUL terminators. */
const MIN_PACKET_SIZE = 10;
/**
 * Ceiling on a declared packet size. Squad splits long responses across
 * packets far below this, so anything larger is a corrupt or hostile header.
 */
const MAX_PACKET_SIZE = 1_048_576;

type RconPacket = { id: number; type: number; body: string };

/**
 * Decodes the complete packets at the head of `source` and returns the
 * unconsumed remainder.
 *
 * @throws {Error} `rcon malformed packet` when a header declares a size outside
 *   [{@link MIN_PACKET_SIZE}, {@link MAX_PACKET_SIZE}]. Without the check a
 *   negative size never advances the cursor (an endless synchronous loop that
 *   blocks the event loop) and a size under 8 reads past the buffer.
 */
function* decodePackets(source: Buffer): Generator<RconPacket, Buffer, undefined> {
  let b = source;
  while (b.byteLength >= 4) {
    const size = b.readInt32LE(0);
    if (size < MIN_PACKET_SIZE || size > MAX_PACKET_SIZE) {
      throw new Error('rcon malformed packet');
    }
    if (b.byteLength - 4 < size) break;
    const id = b.readInt32LE(4);
    const type = b.readInt32LE(8);
    const body = b.subarray(12, 4 + size - 2).toString('utf-8');
    yield { id, type, body };
    b = b.subarray(4 + size);
  }
  return b;
}

/** Longest the write-ahead journal record may hold up the command; see `RconClientOptions.journal`. */
const JOURNAL_SENT_TIMEOUT_MS = 250;

/**
 * Fire-and-forget RCON command. Opens a fresh TCP socket, sends AUTH,
 * executes one command, closes. Rejects when the socket closes before the reply to the command
 * has been read in full, so a partial or missing reply is never reported as success. Used by the panel API as a direct fallback
 * when worker-rcon is not connected yet.
 *
 * This is a second implementation of the protocol that bypasses worker-rcon, so it reports to the
 * RCON command journal itself (#185) when `journal` is given: a `sent` event right before the
 * command is written (awaited for at most 250 ms), then `replied`, `timeout` or `socket_closed`,
 * or a single `refused` event (`connect_failed`, `auth_failed`) when the command was never
 * written. The caller names `source` (`api:direct:<route>`).
 */
export async function rconSendOnce(opts: {
  host: string;
  port: number;
  password: string;
  command: string;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
  journal?: ((event: RconJournalEvent) => Promise<void>) | undefined;
  source?: string | undefined;
}): Promise<string> {
  // A failing journal is a gap, never a failed command, and never an unhandled rejection.
  const record = (
    event: Partial<RconJournalEvent> & Pick<RconJournalEvent, 'phase'>,
  ): Promise<void> | undefined =>
    Promise.resolve()
      .then(() =>
        opts.journal?.({
          command: opts.command,
          requestId: null,
          source: opts.source ?? 'api:direct',
          actorPlayerId: null,
          ...event,
        }),
      )
      .catch(() => undefined);
  let commandWrittenAt: number | null = null;

  const connectTimeout = opts.connectTimeoutMs ?? 3000;
  const commandTimeout = opts.commandTimeoutMs ?? 5000;

  return new Promise((resolve, reject) => {
    const sock = createConnection({ host: opts.host, port: opts.port });
    let buf = Buffer.alloc(0);
    const authId = 1;
    const cmdId = 2;
    const probeId = 3;
    let authed = false;
    let done = false;
    const chunks: string[] = [];

    const bail = (err: Error, reason?: string) => {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      clearTimeout(cmdTimer);
      sock.destroy();
      if (commandWrittenAt === null) {
        void record({
          phase: 'refused',
          reason: reason ?? (authed ? 'not_written' : 'connect_failed'),
        });
      } else {
        void record({
          phase: err.message === 'rcon command timeout' ? 'timeout' : 'socket_closed',
          durationMs: Date.now() - commandWrittenAt,
        });
      }
      reject(err);
    };

    const finish = (answered = true) => {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      clearTimeout(cmdTimer);
      sock.end();
      const reply = chunks.join('');
      if (commandWrittenAt === null) {
        void record({ phase: 'refused', reason: 'not_written' });
      } else {
        void record(
          answered
            ? { phase: 'replied', reply, durationMs: Date.now() - commandWrittenAt }
            : { phase: 'socket_closed', durationMs: Date.now() - commandWrittenAt },
        );
      }
      resolve(reply);
    };

    /** Writes the command after the write-ahead journal record, which never holds it up for long. */
    const writeCommand = async () => {
      const sent = opts.journal ? record({ phase: 'sent' }) : undefined;
      if (sent) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          sent,
          new Promise<void>((resolveTimer) => {
            timer = setTimeout(resolveTimer, JOURNAL_SENT_TIMEOUT_MS);
          }),
        ]);
        clearTimeout(timer);
      }
      if (done) return;
      commandWrittenAt = Date.now();
      sock.write(encodePacket(cmdId, SERVERDATA_EXECCOMMAND, opts.command));
      sock.write(encodePacket(probeId, SERVERDATA_EXECCOMMAND, ''));
    };

    const connectTimer = setTimeout(() => bail(new Error('rcon connect timeout')), connectTimeout);
    const cmdTimer = setTimeout(
      () => bail(new Error('rcon command timeout')),
      commandTimeout + connectTimeout,
    );

    sock.once('connect', () => {
      clearTimeout(connectTimer);
      sock.write(encodePacket(authId, SERVERDATA_AUTH, opts.password));
    });

    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const gen = decodePackets(buf);
      let next: IteratorResult<RconPacket, Buffer>;
      try {
        next = gen.next();
      } catch (err) {
        bail(err as Error);
        return;
      }
      while (!next.done) {
        const pkt = next.value;
        if (!authed) {
          if (pkt.type === SERVERDATA_AUTH_RESPONSE && pkt.id === authId) {
            authed = true;
            void writeCommand();
          } else if (pkt.type === SERVERDATA_AUTH_RESPONSE && pkt.id === -1) {
            bail(new Error('rcon auth failed'), 'auth_failed');
            return;
          }
        } else {
          if (pkt.type === SERVERDATA_RESPONSE_VALUE && pkt.id === cmdId) {
            chunks.push(pkt.body);
          } else if (pkt.type === SERVERDATA_RESPONSE_VALUE && pkt.id === probeId) {
            finish();
            return;
          }
        }
        try {
          next = gen.next();
        } catch (err) {
          bail(err as Error);
          return;
        }
      }
      if (next.value) buf = Buffer.from(next.value);
    });

    sock.on('error', (err) => bail(err));
    sock.on('close', () => {
      if (done) return;
      bail(
        new Error(
          authed ? 'rcon socket closed before the reply' : 'rcon socket closed unexpectedly',
        ),
      );
    });
  });
}
