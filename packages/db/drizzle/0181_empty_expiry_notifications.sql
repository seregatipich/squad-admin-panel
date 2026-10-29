-- Empty the retired expiry_notifications table (T05.0).
--
-- The table left the Drizzle schema in 0176 and the feature is gone. Its
-- alert_event_id foreign key to alert_events is ON DELETE NO ACTION, so a
-- leftover row would block the hourly journal prune of the alert event it
-- references once worker-event-partition stops filtering on the table. This
-- release drops that filter; T05.1 drops the table itself in a later release.
-- DELETE is idempotent, and the previous release only reads the table, so a
-- rollback runs against the emptied table unchanged.
DELETE FROM expiry_notifications;
