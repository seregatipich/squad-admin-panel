-- #217 (B4): serialise the clan roster triggers per clan.
--
-- `clan_members_enforce_priority_limit` and `clan_members_enforce_single_leader`
-- count rows, and under READ COMMITTED two concurrent transactions cannot see
-- each other's uncommitted inserts, so both passed the check and the clan ended
-- up over its priority limit or with two leaders. Each function now locks the
-- clan row (FOR NO KEY UPDATE, which does not conflict with the key-share lock a
-- member insert takes for its foreign key) before counting; the second
-- transaction waits for the first to commit and then counts its rows.
--
-- Rollback-safe: only the bodies of two trigger functions change. The previous
-- release neither calls them directly nor depends on their lock behaviour.
CREATE OR REPLACE FUNCTION public.clan_members_enforce_priority_limit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target_clan uuid;
  used integer;
  slots integer;
BEGIN
  target_clan := COALESCE(NEW.clan_id, OLD.clan_id);
  SELECT max_priority_slots INTO slots FROM clans WHERE id = target_clan FOR NO KEY UPDATE;
  IF slots IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT count(*) INTO used FROM clan_members
  WHERE clan_id = target_clan AND has_priority;
  IF used > slots THEN
    RAISE EXCEPTION
      'clan % priority slots exhausted: % assigned exceeds limit of %',
      target_clan, used, slots
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.clan_members_enforce_single_leader() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target_clan uuid;
  member_total integer;
  leader_total integer;
BEGIN
  target_clan := COALESCE(NEW.clan_id, OLD.clan_id);
  PERFORM 1 FROM clans WHERE id = target_clan FOR NO KEY UPDATE;
  SELECT count(*), count(*) FILTER (WHERE member_role = 'leader')
    INTO member_total, leader_total
    FROM clan_members WHERE clan_id = target_clan;
  IF member_total = 0 THEN
    RETURN NULL;
  END IF;
  IF leader_total <> 1 THEN
    RAISE EXCEPTION
      'clan % must have exactly one leader, found %', target_clan, leader_total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
