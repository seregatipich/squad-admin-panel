import type Redis from 'ioredis';

/**
 * How far above the `BLOCK` window the command timeout of a blocking-read connection sits, so
 * Redis always answers (an empty reply after `BLOCK`) before ioredis gives up on the command.
 */
const BLOCK_TIMEOUT_MARGIN_MS = 10_000;

/**
 * Returns a connection for `XREADGROUP ... BLOCK blockMs` reads.
 *
 * The worker's main client sets a short `commandTimeout` so a Redis blip fails a command instead
 * of hanging a tick. ioredis applies that timeout client-side, so a blocking read on that client
 * is cut off after `commandTimeout` even though Redis would still answer at the end of the block
 * window. The duplicate keeps every other option of `redis` but allows the read to run for the
 * whole window, and it also keeps the block from queueing the other commands of the main client.
 *
 * @param redis - The worker's main client.
 * @param blockMs - The `BLOCK` window the connection will be used with.
 * @returns A new client; the caller owns it and must `quit()` it.
 */
export function duplicateForBlockingRead(redis: Redis, blockMs: number): Redis {
  return redis.duplicate({ commandTimeout: blockMs + BLOCK_TIMEOUT_MARGIN_MS });
}
