-- Rename roles that use the reserved Admins.cfg group name `ClanPriority` (issue #258).
--
-- `ClanPriority` is the synthetic group that carries clan-priority members (`reserve` only). The
-- role routes now answer 400 for that name (case-insensitive, surrounding whitespace ignored) and
-- `buildManagedSegmentBody` no longer writes a role with that name, so an existing role named that
-- way would lose its `Group=` line and its holders' `Admin=` lines on the next sync. Each such role
-- becomes `ClanPriority (role)`, or `ClanPriority (role N)` when that name is taken, in
-- (created_at, id) order. Roles are referenced by id and `roles_name_key` stays satisfied, so the
-- previous release keeps working against the renamed rows.
--
-- When a role was renamed, one `admins_cfg_sync_outbox` row per panel-hosted server queues a sync,
-- so the file gets the renamed group without waiting for an unrelated role event. No `audit_log`
-- row is written: the hash chain is appended by the application, and each rename is reported with
-- a NOTICE in the migrator output instead.
DO $$
DECLARE
	legacy record;
	candidate text;
	suffix integer;
	renamed integer := 0;
BEGIN
	FOR legacy IN
		SELECT id, name
		FROM roles
		WHERE lower(regexp_replace(name, '^\s+|\s+$', '', 'g')) = 'clanpriority'
		ORDER BY created_at, id
	LOOP
		suffix := 1;
		candidate := 'ClanPriority (role)';
		WHILE EXISTS (SELECT 1 FROM roles WHERE name = candidate) LOOP
			suffix := suffix + 1;
			candidate := format('ClanPriority (role %s)', suffix);
		END LOOP;
		UPDATE roles SET name = candidate WHERE id = legacy.id;
		RAISE NOTICE 'role % renamed from % to %', legacy.id, quote_literal(legacy.name), quote_literal(candidate);
		renamed := renamed + 1;
	END LOOP;

	IF renamed > 0 THEN
		INSERT INTO admins_cfg_sync_outbox (server_id, payload)
		SELECT
			s.id,
			jsonb_build_object(
				'reason', 'role.reserved_name_renamed',
				'actor_player_id', NULL,
				'enqueued_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
				'request_id', 'migration-0166-rename-clan-priority-roles'
			)
		FROM servers s
		WHERE s.deleted_at IS NULL AND s.runtime = 'container';
	END IF;
END
$$;
