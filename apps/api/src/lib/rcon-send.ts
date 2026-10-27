import { createConnection } from 'node:net';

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

/**
 * Fire-and-forget RCON command. Opens a fresh TCP socket, sends AUTH,
 * executes one command, closes. Rejects when the socket closes before the reply to the command
 * has been read in full, so a partial or missing reply is never reported as success. Used by the panel API as a direct fallback
 * when worker-rcon is not connected yet.
 */
export async function rconSendOnce(opts: {
  host: string;
  port: number;
  password: string;
  command: string;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}): Promise<string> {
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

    const bail = (err: Error) => {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      clearTimeout(cmdTimer);
      sock.destroy();
      reject(err);
    };

    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      clearTimeout(cmdTimer);
      sock.end();
      resolve(chunks.join(''));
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
            sock.write(encodePacket(cmdId, SERVERDATA_EXECCOMMAND, opts.command));
            sock.write(encodePacket(probeId, SERVERDATA_EXECCOMMAND, ''));
          } else if (pkt.type === SERVERDATA_AUTH_RESPONSE && pkt.id === -1) {
            bail(new Error('rcon auth failed'));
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
