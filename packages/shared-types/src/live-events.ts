/**
 * Events pushed to browsers over `/api/v1/ws/live`.
 *
 * The API publishes them on the live bus and the web client consumes them, so the union is
 * defined once, here. A change to a payload is a change to both sides at compile time.
 */

/** Chat channels the panel archives. */
export type ChatChannel = 'ChatAll' | 'ChatTeam' | 'ChatSquad' | 'ChatAdmin';

/** One chat line, as pushed in `chat.message` and returned by the chat archive routes. */
export interface ChatMessageLiveView {
  id: string;
  server_id: string;
  ts: string;
  channel: ChatChannel;
  player_id: string | null;
  player_name: string;
  steam_id64: string | null;
  eos_id: string | null;
  message: string;
  /** Which pipeline carried the line — same values the archive row's `source` uses. */
  source: 'log' | 'rcon' | 'panel';
}

/** A staff note on a player, as pushed in `player.note.*`. */
export interface PlayerNoteLiveView {
  id: string;
  player_id: string;
  author: { id: string; name: string; role_color: string | null };
  body: string;
  created_at: string;
  updated_at: string | null;
  edited: boolean;
}

export type LiveEvent =
  | {
      type: 'server.status';
      ts: string;
      data: {
        server_id: string;
        status: string;
        source:
          | 'reconciler'
          | 'install'
          | 'delete'
          | 'stop'
          | 'start'
          | 'restart'
          | 'force_stop'
          | 'crash_detected'
          | 'crash_loop'
          | 'external';
      };
    }
  | {
      type: 'server.deleted';
      ts: string;
      data: { server_id: string; deleted_at: string; by: string | null };
    }
  | {
      type: 'server.restored';
      ts: string;
      data: { old_server_id: string; new_server_id: string };
    }
  | {
      type: 'rcon.status';
      ts: string;
      data: { server_id: string; state: string; player_count?: number };
    }
  | {
      /**
       * New rows landed in `events` (see plugins/events-feed.ts). Carries no
       * row data: open event lists refetch through the permission-checked
       * REST route. `server_id` is null for global events.
       */
      type: 'server.events.appended';
      ts: string;
      data: { server_id: string | null; kinds: string[] };
    }
  | {
      type: 'rcon.roster';
      ts: string;
      data: { server_id: string; player_count: number; polled_at: string };
    }
  | {
      type: 'server.seeding';
      ts: string;
      data: {
        server_id: string;
        state: 'seeding' | 'live';
        current_players: number;
        live_at: number;
        progress_pct: number;
        started_at: string | null;
        layer: string | null;
      };
    }
  | {
      type: 'bridge.connection';
      ts: string;
      data: { state: 'up' | 'down'; down_for_s: number };
    }
  | {
      type: 'note.created';
      ts: string;
      data: {
        player_id: string;
        note: PlayerNoteLiveView;
      };
    }
  | {
      /** A note was edited; carries the whole edited note (#449). */
      type: 'note.updated';
      ts: string;
      data: {
        player_id: string;
        note: PlayerNoteLiveView;
      };
    }
  | {
      /** A note was (soft-)deleted (#449). */
      type: 'note.deleted';
      ts: string;
      data: { player_id: string; note_id: string };
    }
  | {
      type: 'mark_type.changed';
      ts: string;
      data: { action: 'created' | 'updated' | 'reordered' };
    }
  | {
      type: 'session.revoked';
      ts: string;
      data: { player_id: string; session_id: string };
    }
  | {
      type: 'issue.created';
      ts: string;
      data: { issue: IssueLiveView };
    }
  | {
      type: 'issue.updated';
      ts: string;
      data: { issue: IssueLiveView };
    }
  | {
      type: 'issue.comment.created';
      ts: string;
      data: { issue_id: string; comment: IssueCommentLiveView };
    }
  | {
      type: 'mark.changed';
      ts: string;
      data: {
        player_id: string;
        action: 'set' | 'cleared';
        mark: {
          id: string;
          player_id: string;
          mark_type_id: number;
          comment: string | null;
          created_by: string;
          created_by_name: string | null;
          created_at: string;
          cleared_by: string | null;
          cleared_by_name: string | null;
          cleared_at: string | null;
          clear_reason: string | null;
          active: boolean;
          mark_type: {
            id: number;
            slug: string;
            label_en: string;
            label_ru: string;
            icon: string;
            severity: number;
          };
        };
      };
    }
  | {
      type: 'chat.message';
      ts: string;
      data: ChatMessageLiveView;
    }
  | {
      type: 'combat.event';
      ts: string;
      data: {
        server_id: string;
        match_id: string | null;
        kind: 'combat_damage' | 'combat_wound' | 'combat_death' | 'combat_revive';
        attacker_player_id: string | null;
        victim_player_id: string | null;
        weapon: string | null;
        damage: number | null;
        is_teamkill: boolean;
        is_suicide: boolean;
        occurred_at: string;
      };
    }
  | {
      /**
       * A vehicle was damaged or destroyed; published by log-ingest
       * (`apps/workers/log-ingest/src/combat/store.ts`). Gated like
       * `combat.event`: only sockets with combat:view receive it.
       */
      type: 'combat.vehicle';
      ts: string;
      data: {
        server_id: string;
        match_id: string | null;
        kind: 'vehicle_destroyed' | 'vehicle_damage';
        attacker_player_id: string | null;
        victim_vehicle: string;
        attacker_vehicle: string | null;
        weapon: string | null;
        damage: number | null;
        occurred_at: string;
      };
    }
  | {
      type: 'vote.ended';
      ts: string;
      data: {
        vote_id: string;
        server_id: string;
        vote_type: string;
        initiator_player_id: string | null;
        map_current: string | null;
        map_next: string | null;
        map_target: string | null;
        votes_collected: number;
        votes_required: number;
        result: string | null;
        started_at: string;
        ended_at: string;
      };
    }
  | {
      type: 'report.created';
      ts: string;
      data: { report: ReportLiveView };
    }
  | {
      type: 'report.updated';
      ts: string;
      data: { report: ReportLiveView };
    }
  | {
      type: 'appeal.created';
      ts: string;
      data: { appeal_id: string; number: number; status: string };
    }
  | {
      type: 'appeal.updated';
      ts: string;
      data: { appeal_id: string; number: number; status: string };
    }
  | {
      type: 'server.map.changed';
      ts: string;
      data: { server_id: string; action: string; layer: string | null };
    }
  | {
      type: 'externalban.matched';
      ts: string;
      data: {
        server_id: string;
        player_id: string | null;
        source_id: string;
        external_ban_id: string;
        steam_id64: string;
        eos_id: string | null;
        name: string;
        source_name: string;
        reason: string | null;
        action: 'none' | 'alert' | 'kick';
        kick_enqueued?: boolean;
      };
    }
  | {
      /**
       * A file arrived through a one-time delegated-upload link (VIDEO-3,
       * #159). `player_id` is the admin who minted the token, and `live.ts`
       * delivers the frame only to that admin's own sockets.
       */
      type: 'media.uploaded';
      ts: string;
      data: {
        player_id: string | null;
        media_id: string;
        token_id: string;
        target_entity_type: 'player' | 'moderation_action' | 'match' | 'issue' | null;
        target_entity_id: string | null;
      };
    }
  | {
      type: 'alert.triggered';
      ts: string;
      data: Record<string, unknown>;
    };

export interface IssuePlayerRef {
  id: string;
  name: string;
}

export interface IssueLabelRef {
  id: string;
  name: string;
  color: string;
}

export interface IssueLiveView {
  id: string;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'in_progress' | 'closed';
  author_player_id: string;
  assignee_player_id: string | null;
  author: IssuePlayerRef | null;
  assignee: IssuePlayerRef | null;
  labels: IssueLabelRef[];
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface IssueCommentLiveView {
  id: string;
  issue_id: string;
  author_player_id: string;
  author: IssuePlayerRef | null;
  body: string;
  created_at: string;
}

export interface ReportLiveView {
  id: string;
  server_id: string;
  reporter_player_id: string | null;
  target_player_id: string | null;
  target_raw: string | null;
  body: string;
  source: 'ingame' | 'ui';
  status: 'pending' | 'in_review' | 'resolved' | 'rejected';
  handler_player_id: string | null;
  resolution_note: string | null;
  created_at: string;
  claimed_at: string | null;
  resolved_at: string | null;
}
