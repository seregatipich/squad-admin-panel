# worker-automation - API surface

No HTTP surface of its own. Rules are managed by `@squad/api` (`apps/api/src/routes/automation-rules.ts`); this worker consumes them.

| Endpoint | Purpose |
|---|---|
| `GET/POST /api/v1/automation-rules`, `PUT/DELETE /api/v1/automation-rules/:id` | CRUD. Reads need `trigger:view`; writes need `trigger:edit` **plus** the right to perform the rule's action yourself: `mod:kick`/`mod:warn` for `kick`/`warn`; for `rcon_command` one of `mod:ban_perm`, `mod:kick`, `mod:warn`, or the Squad rights `chat`, `changemap`, `manageserver` matching the command - otherwise `403 { error: 'forbidden', required: [...] }`. Unknown `server_id` is `404 server_not_found`. Mutations are audited with before/after snapshots. |
| `POST /api/v1/automation-rules/:id/dry-run` | Evaluate against a sample without executing the action (`trigger:edit`); persists an `automation_runs` row with `dry_run=true`. A rule whose stored action no longer validates is answered with 400 `invalid_action` and records no run. The API has no path onto `rcon:commands:*`. |
| `GET /api/v1/automation-runs` | Firing history (real firings and dry-runs) |
