/**
 * Chat flag rules: `GET/POST /settings/chat-flag-rules`, `PATCH/DELETE /settings/chat-flag-rules/{id}` and
 * `POST /settings/chat-flag-rules/reindex`. DTOs are hand-written from
 * `crates/panel/src/features/moderation/types.rs` (garnison-backend); routes at `moderation/routes.rs:354`.
 * Every route needs `bans:rules_manage`.
 */

import type { CallOptions } from './transport';
import { getJson, sendEmpty, sendJson } from './transport';

/** `FlagKind` — `moderation/types.rs:748`. */
export const FLAG_KINDS = ['word', 'regex'] as const;
export type FlagKind = (typeof FLAG_KINDS)[number];

/** `FlagLang` — `moderation/types.rs:772`: which messages a rule looks at. */
export const FLAG_LANGS = ['all', 'ru', 'en'] as const;
export type FlagLang = (typeof FLAG_LANGS)[number];

/** Longest pattern (`moderation/service/mod.rs:22`). */
export const FLAG_PATTERN_MAX = 200;

/** `ChatFlagView` — `moderation/types.rs:724`. */
export interface ChatFlagView {
  id: number;
  kind: FlagKind;
  pattern: string;
  lang: FlagLang;
  /** Applied to new chat lines. */
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

/** `CreateChatFlag` — `moderation/types.rs:789` (`deny_unknown_fields`). */
export interface CreateChatFlag {
  kind: FlagKind;
  pattern: string;
  /** Defaults to `all`. */
  lang?: FlagLang;
  /** Defaults to `true`. */
  enabled?: boolean;
}

/** `UpdateChatFlag` — `moderation/types.rs:805`: absent fields stay. */
export type UpdateChatFlag = Partial<CreateChatFlag>;

/** `GET /settings/chat-flag-rules` — every rule, unpaged (`{ items }`, `moderation/routes.rs:1243`). */
export async function listChatFlags(options?: CallOptions): Promise<ChatFlagView[]> {
  return (await getJson<{ items: ChatFlagView[] }>('/settings/chat-flag-rules', undefined, options))
    .items;
}

/** `POST /settings/chat-flag-rules` (`201`, audited `chat_flag_rules.create`). */
export function createChatFlag(body: CreateChatFlag): Promise<ChatFlagView> {
  return sendJson<ChatFlagView>('POST', '/settings/chat-flag-rules', body);
}

/** `PATCH /settings/chat-flag-rules/{id}` (audited `chat_flag_rules.update`). */
export function updateChatFlag(id: number, body: UpdateChatFlag): Promise<ChatFlagView> {
  return sendJson<ChatFlagView>('PATCH', `/settings/chat-flag-rules/${id}`, body);
}

/** `DELETE /settings/chat-flag-rules/{id}` (audited `chat_flag_rules.delete`). */
export function deleteChatFlag(id: number): Promise<void> {
  return sendEmpty('DELETE', `/settings/chat-flag-rules/${id}`);
}

/**
 * `POST /settings/chat-flag-rules/reindex` — starts the `chat_reindex` job over the chat of the last
 * 90 days (`moderation/service/chat_flags.rs:20`); `202 { job_id }`, `409 job_running` while one runs.
 */
export function startChatReindex(): Promise<{ job_id: string }> {
  return sendJson<{ job_id: string }>('POST', '/settings/chat-flag-rules/reindex');
}
