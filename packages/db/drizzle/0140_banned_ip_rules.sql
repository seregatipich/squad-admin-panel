-- BANIP-1: IP ban rules for the player-card "по IP" ban subject.
--
-- Squad's AdminBan only accepts EOS/Steam identifiers, so an IP ban cannot be
-- written to Bans.cfg. It is enforced by worker-log-ingest instead: a
-- player.connected event whose IP matches an active rule is kicked, mirroring
-- banned_name_rules.
--
-- `pattern` is text, not inet/cidr: Postgres normalizes host-form inet input
-- (10.1.2.3/24 -> 10.1.2.0/24), but the panel must keep the operator's exact
-- notation for display. Validation lives in the API layer
-- (@squad/shared-config/banned-ips).
--
-- Expand-only: a new table touched by no existing release.
CREATE TABLE banned_ip_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pattern text NOT NULL,
  reason text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES players(id) ON DELETE set null,
  created_at timestamptz NOT NULL DEFAULT now(),
  hit_count integer NOT NULL DEFAULT 0,
  last_hit_at timestamptz
);
CREATE UNIQUE INDEX banned_ip_rules_pattern_key ON banned_ip_rules (pattern);
CREATE INDEX banned_ip_rules_active_idx ON banned_ip_rules (is_active) WHERE is_active;
