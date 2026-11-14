import { createHash } from 'node:crypto';
import type { ParsedChat } from '../parser/chat.js';

/**
 * How long a handled chat line is remembered. A stream entry is redelivered
 * within seconds; the automation cooldown (60 s) covers a player repeating the
 * line.
 */
export const CHAT_DEDUP_TTL_SECONDS = 15;

export interface ChatClaimRedis {
  set(key: string, value: string, mode: 'EX', seconds: number, flag: 'NX'): Promise<unknown>;
}

/**
 * Stable per-player identity of a chat line for dedupe and cooldown keys: EOS
 * id first, then SteamID, then the display name when the line carries no ids.
 */
export function chatSenderIdentity(chat: ParsedChat): string {
  return chat.eosId ?? chat.steamId64 ?? `name:${chat.playerName}`;
}

function digest(...parts: string[]): string {
  return createHash('sha1').update(parts.join('\n')).digest('hex');
}

async function claim(redis: ChatClaimRedis | null, key: string): Promise<boolean> {
  if (!redis) return true;
  return (await redis.set(key, '1', 'EX', CHAT_DEDUP_TTL_SECONDS, 'NX')) === 'OK';
}

/**
 * Claims the right to react to one chat line (#2) with an automation. A stream
 * entry of worker-rcon's RCON chat feed can be delivered more than once (a
 * redelivery after a consumer crash), and each delivery must not fire again.
 * The first caller claims
 * `chat:handled:<server>:<sender>:<channel>:<hash of the text>`; the timestamp
 * is not part of the key so a redelivery with a different receive time still
 * matches.
 *
 * @param redis - the connection, or `null` when Redis is unavailable (then every delivery is handled)
 * @param serverId - the server the line came from
 * @param chat - the chat line
 * @returns `true` for the first delivery of this line, `false` for a repeat
 */
export function claimChatLine(
  redis: ChatClaimRedis | null,
  serverId: string,
  chat: ParsedChat,
): Promise<boolean> {
  return claim(
    redis,
    `chat:handled:${serverId}:${chatSenderIdentity(chat)}:${chat.channel}:${digest(chat.message)}`,
  );
}
