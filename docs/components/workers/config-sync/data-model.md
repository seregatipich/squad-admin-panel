# worker-config-sync — Data model

Reads `roles`, `role_squad_permissions` (source of truth for permissions, one of 21 spec keys), `players` (`role_id IS NOT NULL`; the ids of a server's ledger bans when it writes a `bans_cfg.checkpoint`), `moderation_actions` (the same) and `servers` (`deleted_at IS NULL`, drives the active streams); schemas in `packages/db/src/schema/`. Writes `audit_log`, `events` (`bans_cfg.changed`) plus Redis keys.

## Writes

- `audit_log`: `action_type` `admins_cfg.synced` / `admins_cfg.force_synced` / `admins_cfg.sync_failed`; chained `row_hash`. `context.reload` is `enqueued | skipped_rcon_disconnected | failed`. Payloads: [api.md](./api.md#output-audit_log-rows).
- `events`: one `bans_cfg.changed` row per observed change of a panel-hosted server's `Bans.cfg` (`server_id` set, `actor_kind = 'system'`, `actor_id = 'config-sync'`, `version` 1; payload `{ baseline, added: [{ id, expiry_unix }], removed: [...], lines_total }`, schema `bansCfgChangedPayload` in `@squad/shared-types`). The first row of a server is the baseline. Idempotent on `(event_id, occurred_at)`; kept for the `events` retention (24 months by default). Folded by `loadBansCfgObservation`; no table of its own.
- `events`: about one `bans_cfg.checkpoint` row a day per panel-hosted server, only the newest is kept (same actor and `version`; payload `{ baseline_at, present: [{ id, expiry_unix, seen_at }], gone: [{ id, expiry_unix, seen_at, gone_at }] }`, schema `bansCfgCheckpointPayload` in `@squad/shared-types`). `gone` is shrunk by `compactGoneLines` (see [Remote lists](../../../operations/remote-lists.md#banscfg-observation-gone_at-and-expired_in_file)); writing it reads the server's `moderation_actions` `ban` rows and `players` ids once per checkpoint. `loadBansCfgObservation` starts its fold from it, so the observation outlives the retention drop of the oldest `bans_cfg.changed` rows.
- `admins-cfg:status:<server_id>`: see [api.md](./api.md#output-admins-cfgstatusserver_id).
- `rcon:commands:<server_id>`: `AdminReloadServerConfig` with `request_id=admins-cfg-sync:<outbox_id>`; a live server counts as applied only after an exact `ok=true` result.

## Managed segment

```
//SQUAD-PANEL BEGIN — не редактировать вручную
Group=<roleA>:perm1,perm2,...
Group=<roleB>:perm1,...
                                    (blank line if both groups and admins are present)
Admin=<steam_id64>:<roleA>
Admin=<steam_id64>:<roleB>
//SQUAD-PANEL END
```

Invariants:

- Roles with zero Squad permissions are omitted, with their `Admin=` lines (panel-only roles).
- `Group=` sorted by role name, permissions sorted alphabetically, `Admin=` sorted by `(role_name, steam_id64)`; determinism keeps the sha256 stable.
- Every inner line is blank, `Group=` or `Admin=`. A role name that is blank or contains a control/line-separator character, `:`, `,` or `/` (`isAdminsCfgSafeRoleName`) is omitted with all its `Admin=` lines, and so is a role named `ClanPriority` (any case, surrounding whitespace ignored): that name belongs to the synthetic clan-priority group, which always holds `reserve` only. The API rejects such names on create/rename, and migration `0166` renamed the roles that already had one (`ClanPriority (role)`). A role with Squad permissions that is still left out (created by another path) makes the sync log `roles with Squad permissions are left out of Admins.cfg (reserved or unsafe name)` with the role names, on every sync of every server, until it is renamed. Comments and clan names are flattened to one line (control characters become a space, runs of `/` collapse), so a marker can never appear inside the segment.
- Line endings are `\r\n` (Squad expects this on Linux too).
- Bytes outside the markers are preserved verbatim; other tools may use their own fences (e.g. `//SQSTAT DELIMETER`).
- Idempotency/drift hash: `sha256(segment_body_with_CRLF)`.
