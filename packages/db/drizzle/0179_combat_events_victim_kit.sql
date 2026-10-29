-- combat_events.victim_kit: the kit (a ListPlayers role id such as RU_Medic_01, or the soldier pawn
-- class when the role is not certain) the victim was playing, next to attacker_kit, which log-ingest
-- now fills too. Nullable and written only by the new release, so the previous release keeps working.
ALTER TABLE "combat_events" ADD COLUMN IF NOT EXISTS "victim_kit" text;
