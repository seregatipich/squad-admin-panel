# `rbac` — troubleshooting

A direct database edit does not invalidate the API's process-local permission cache: the change shows within 30 s, or at once after `docker compose restart api`.

## Wedge after reinstall — login lands on `/me`, Owner claim did not fire

Symptom: after dropping and recreating the DB, Steam login succeeds but issues a `self_service` session (lands on `/me`); the DB shows `panel_meta.first_owner_claimed = false` and `players.role_id IS NULL`. Cause: code from before 2026-04-25 short-circuited `claimFirstOwner` on the host file `/var/lib/squad-panel/.first-owner-claimed`, which survives `docker compose down -v`.

```bash
docker compose exec -T postgres psql -U admin admin -c "SELECT * FROM panel_meta;"
sudo ls -la /var/lib/squad-panel/.first-owner-claimed   # a stale file confirms the wedge
```

Current code needs no fix: the DB is authoritative and the sentinel is informational (`sudo rm` is harmless). On legacy code either delete the sentinel and log in again, or assign Owner directly:

```bash
docker compose exec -T postgres psql -U admin admin -c "
  UPDATE players SET role_id = (SELECT id FROM roles WHERE name = 'Owner' AND is_system_role = true)
  WHERE steam_id64 = <steam_id64>;
  UPDATE panel_meta SET first_owner_claimed = true WHERE id = 1;
"
docker compose restart api
```

The reinstall runbook in `docs/operations/migrations.md` lists the sentinel deletion.

## Owner lockout — panel has no active Owner

`first_owner_claimed = true` but the only Owner was reassigned or lost `role_id` (possible only through a direct DB edit; the API guard `cannot_remove_last_owner` blocks it). Emergency recovery:

```bash
psql "$DATABASE_URL" -c "
  UPDATE players
  SET role_id = (SELECT id FROM roles WHERE name = 'Owner' AND is_system_role = true)
  WHERE steam_id64 = <steam_id64_of_trusted_player>;
"
```

## Owner role missing

If migrations never seeded Owner, `claimFirstOwner` returns `no_owner_role` and the Steam callback answers `500 owner_role_missing`: nobody gets in. If Owner was deleted after a successful claim, every login ends in a `self_service` session on `/me`.

```bash
psql "$DATABASE_URL" -c "SELECT name, is_system_role FROM roles;"
pnpm db:migrate   # then check again
```

If `first_owner_claimed` is already `true`, INSERT the Owner role manually (copy from the `0009_panel_rbac.sql` seed) and assign a player as above.

## Permissions stale after a role change

`PUT /players/:id/role` and `PUT /roles/:id` invalidate the cache in the handling process only. A change made by another process (`role-expirer` worker) or by SQL is picked up when the entry expires (30 s); restart the api container to drop everything. There is nothing in Redis to inspect.

## `owner_role_immutable` (400)

The Owner role (`is_system_role = true AND name = 'Owner'`) cannot be edited or deleted through the API, by design. Changing its permissions needs a direct DB write on `role_permissions`, then the usual cache wait or api restart.

## Deleted preset role

Seeded presets (Admin, Moderator, ...) have `is_system_role = false` and can be deleted; nothing re-creates them. Re-create via `POST /api/v1/roles`.

## Useful queries

```sql
SELECT p.steam_id64, p.canonical_name, r.name AS role FROM players p
LEFT JOIN roles r ON r.id = p.role_id ORDER BY r.name NULLS LAST, p.canonical_name;
SELECT permission_key FROM role_permissions
WHERE role_id = (SELECT id FROM roles WHERE name = 'Admin') ORDER BY permission_key;
```
