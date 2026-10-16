-- Ban-extension request queue: add the transient 'applying' claim state.
--
-- An approve now takes the row pending -> 'applying' before AdminBan is sent,
-- so a concurrent decision loses the compare-and-set before either side has
-- banned the player. A failed enforcement rolls the row back to 'pending'.
-- 'applying' never reaches a terminal state on its own: an operator re-decides
-- the row (the PATCH guard treats it as already claimed) after checking what
-- actually happened on the server.
--
-- Expand-only in spirit: widens a CHECK on a table introduced by 0140 in the
-- same release window — no prior release contains data needing migration.
ALTER TABLE ban_extension_requests
  DROP CONSTRAINT ban_extension_requests_status_enum,
  ADD CONSTRAINT ban_extension_requests_status_enum
    CHECK (status IN ('pending','applying','approved','rejected'));
