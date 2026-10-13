import { sql } from 'drizzle-orm';
import { bigint, check, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { players } from './players.js';

export const MEDIA_UPLOAD_TOKEN_TARGET_TYPES = [
  'player',
  'moderation_action',
  'match',
  'issue',
] as const;
export type MediaUploadTokenTargetType = (typeof MEDIA_UPLOAD_TOKEN_TARGET_TYPES)[number];

/** One-time delegated-upload credentials. */
export const mediaUploadTokens = pgTable(
  'media_upload_tokens',
  {
    id: uuid('id').primaryKey().notNull(),
    tokenHash: text('token_hash').notNull(),
    issuedByPlayerId: uuid('issued_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    targetEntityType: text('target_entity_type'),
    targetEntityId: uuid('target_entity_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true, mode: 'date' }),
    maxSizeBytes: bigint('max_size_bytes', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    check(
      'media_upload_tokens_target_type_check',
      sql`${table.targetEntityType} IS NULL
       OR ${table.targetEntityType} IN ('player','moderation_action','match','issue')`,
    ),
    check(
      'media_upload_tokens_target_pair_check',
      sql`(${table.targetEntityType} IS NULL) = (${table.targetEntityId} IS NULL)`,
    ),
    uniqueIndex('media_upload_tokens_token_hash_key').on(table.tokenHash),
  ],
);

export type MediaUploadTokenRow = typeof mediaUploadTokens.$inferSelect;
export type NewMediaUploadToken = typeof mediaUploadTokens.$inferInsert;
