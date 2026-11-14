import type { DatabaseClient } from '@squad/db';
import { matches, moderationActions, players } from '@squad/db/schema';
import type { MediaLinkEntityType } from '@squad/shared-types';
import { eq } from 'drizzle-orm';

/**
 * Most evidence items `GET /api/v1/players/:playerId/media` returns, newest
 * link first; bounds the response for a player with a long moderation history.
 */
export const PLAYER_MEDIA_LIMIT = 500;

/** Checks whether the polymorphic target of a `media_links` row exists, per `entity_type`. */
export async function entityExists(
  db: DatabaseClient,
  entityType: MediaLinkEntityType,
  entityId: string,
): Promise<boolean> {
  switch (entityType) {
    case 'player': {
      const rows = await db
        .select({ id: players.id })
        .from(players)
        .where(eq(players.id, entityId))
        .limit(1);
      return rows.length > 0;
    }
    case 'moderation_action': {
      const rows = await db
        .select({ id: moderationActions.id })
        .from(moderationActions)
        .where(eq(moderationActions.id, entityId))
        .limit(1);
      return rows.length > 0;
    }
    case 'match': {
      const rows = await db
        .select({ id: matches.id })
        .from(matches)
        .where(eq(matches.id, entityId))
        .limit(1);
      return rows.length > 0;
    }
    default:
      return false;
  }
}
