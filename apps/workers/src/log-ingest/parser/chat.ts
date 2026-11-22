/**
 * Chat message shape shared by the RCON chat feed (`../chat/rcon-chat.ts`) and
 * the chat automation (`../automation/chat.ts`).
 *
 * Squad writes no chat to SquadGame.log; chat reaches log-ingest only through
 * worker-rcon's `rcon:chat:<serverId>` stream.
 */
type ChatChannel = 'ChatAll' | 'ChatTeam' | 'ChatSquad' | 'ChatAdmin';

export interface ParsedChat {
  ts: string;
  channel: ChatChannel;
  eosId: string | null;
  steamId64: string | null;
  playerName: string;
  message: string;
}
