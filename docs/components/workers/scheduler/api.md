# worker-scheduler - API surface

The worker has no HTTP surface. The rotation calendar routes live in `apps/api/src/routes/server-rotation-calendar.ts`:

- `GET /api/v1/servers/:id/rotation-schedule`: entries, match history, weekly profiles, conflict warnings and `can_edit`, limited to `from`..`to` (default 7 days back to 30 ahead). `warnings` is keyed by entry id and covers only unexecuted entries; the `depot:updating` flag is read once per request.
- `POST`, `PATCH`, `DELETE` on the same path manage one-off layer changes. A `PATCH` that moves `scheduled_at` clears `last_executed_at`, so an executed entry runs again at its new time.
- `PUT /api/v1/servers/:id/rotation-profiles` replaces the default and weekday managed-segment profiles.

Reads need `panel_access`; mutations need the Squad `changemap` permission. The API audits mutations; the scheduler emits `server.rotation_schedule.execute` and `rotation.profile_applied`.
