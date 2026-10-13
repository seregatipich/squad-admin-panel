-- Ban-extension request queue.
--
-- A moderator with mod:ban_temp but without mod:ban_perm who hit the
-- permanent-ban ceiling files a request here; someone holding mod:ban_extend
-- approves or rejects it in the panel queue. Approving issues a fresh AdminBan
-- with the requested length — Squad's Bans.cfg is append-only, so the later
-- line effectively extends the ban.
--
-- ban_length mirrors moderation_actions.context.ban_length: the RCON duration
-- string sent to AdminBan, where '0' is permanent.
--
-- One open request per moderation action: the partial unique index on
-- moderation_action_id WHERE status='pending' makes a second request on the
-- same ban wait for the first to be decided.
--
-- Expand-only: a new table touched by no existing release.
CREATE TABLE ban_extension_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigserial NOT NULL,
  moderation_action_id uuid NOT NULL REFERENCES moderation_actions(id) ON DELETE cascade,
  player_id uuid NOT NULL REFERENCES players(id) ON DELETE cascade,
  server_id uuid NOT NULL REFERENCES servers(id) ON DELETE cascade,
  requested_by uuid NOT NULL REFERENCES players(id) ON DELETE cascade,
  ban_length text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  decided_by uuid REFERENCES players(id) ON DELETE set null,
  decision_note text,
  applied_action_id uuid REFERENCES moderation_actions(id) ON DELETE set null,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE UNIQUE INDEX ban_extension_requests_number_key ON ban_extension_requests (number);
CREATE INDEX ban_extension_requests_status_created_idx ON ban_extension_requests (status, created_at);
CREATE INDEX ban_extension_requests_player_idx ON ban_extension_requests (player_id);
CREATE INDEX ban_extension_requests_action_idx ON ban_extension_requests (moderation_action_id);
CREATE UNIQUE INDEX ban_extension_requests_open_action_unique_idx
  ON ban_extension_requests (moderation_action_id) WHERE status = 'pending';
ALTER TABLE ban_extension_requests
  ADD CONSTRAINT ban_extension_requests_status_enum
    CHECK (status IN ('pending','approved','rejected')),
  ADD CONSTRAINT ban_extension_requests_ban_length_len
    CHECK (char_length(ban_length) BETWEEN 1 AND 64),
  ADD CONSTRAINT ban_extension_requests_reason_len
    CHECK (char_length(reason) BETWEEN 1 AND 1000),
  ADD CONSTRAINT ban_extension_requests_decision_note_len
    CHECK (decision_note IS NULL OR char_length(decision_note) <= 2000);
