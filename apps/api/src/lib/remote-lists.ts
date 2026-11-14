import { createHash, randomBytes } from 'node:crypto';

/**
 * Raw remote-list token entropy: 32 bytes is 43 base64url characters, far
 * beyond any feasible enumeration of the token space.
 */
const REMOTE_LIST_TOKEN_BYTES = 32;

/** File names a game server requests; the extension is part of the URL it is given. */
export const REMOTE_LIST_FILES = { 'admins.cfg': 'admins', 'bans.cfg': 'bans' } as const;
export type RemoteListFile = keyof typeof REMOTE_LIST_FILES;

/** A freshly minted token: `raw` is shown once, only `hash` is stored. */
export interface MintedRemoteListToken {
  raw: string;
  /** Hex sha-256 of `raw`, the only form written to `remote_list_tokens`. */
  hash: string;
}

export function mintRemoteListToken(): MintedRemoteListToken {
  const raw = randomBytes(REMOTE_LIST_TOKEN_BYTES).toString('base64url');
  return { raw, hash: hashRemoteListToken(raw) };
}

export function hashRemoteListToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Builds the URL an operator pastes into `RemoteAdminListHosts.cfg` /
 * `RemoteBanListHosts.cfg`. The token travels in the query string because the
 * game fetches a plain URL and cannot send a header; `redactSensitiveUrl`
 * masks it in the request logs.
 *
 * @param panelPublicUrl - `PANEL_PUBLIC_URL`, with or without a trailing slash.
 * @param file - Which list the URL serves.
 * @param raw - The raw token.
 */
export function remoteListUrl(panelPublicUrl: string, file: RemoteListFile, raw: string): string {
  return `${panelPublicUrl.replace(/\/+$/, '')}/api/v1/public/remote-lists/${file}?token=${encodeURIComponent(raw)}`;
}

/** Fetches allowed from one IP per minute; a game server polls once every few minutes. */
export const REMOTE_LIST_FETCHES_PER_MINUTE = 120;
export const REMOTE_LIST_RATE_LIMIT_PREFIX = 'remote-lists:fetch-rl:';
