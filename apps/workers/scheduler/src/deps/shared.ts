import { enqueueRconCommand, type RconOperatorCommandName } from '@squad/shared-types';
import type Redis from 'ioredis';
import type { SendRconCommandInput } from '../due-occurrence.js';

export async function isDepotUpdating(redis: Pick<Redis, 'get'>): Promise<boolean> {
  return (await redis.get('depot:updating')) !== null;
}

/**
 * Enqueues an operator RCON command onto worker-rcon's command stream. The
 * actual RCON round-trip and result polling happen in `worker-rcon`
 * (`apps/workers/rcon`). `requestId` lets a caller that may re-send the same
 * action (the map-vote, rotation-schedule, seed-schedule and scheduled-task
 * ticks) pin a deterministic request id, which worker-rcon executes at most
 * once; omitted, a random one is used.
 */
export async function sendRconCommand(
  redis: Pick<Redis, 'xadd'>,
  input: SendRconCommandInput,
  requestId?: string,
): Promise<void> {
  await enqueueRconCommand(
    redis,
    input.serverId,
    { command: input.command as RconOperatorCommandName, args: input.args },
    requestId,
  );
}
