# `api-tokens` — programmatic access via Bearer

Long-lived per-user API tokens for scripts, CI, monitoring and Discord integrations that call the REST API without a browser session. Authentication lives in [`apps/api/src/plugins/auth.ts`](../../../apps/api/src/plugins/auth.ts); the audit actor is wired in [`plugins/audit.ts`](../../../apps/api/src/plugins/audit.ts).

## Scope

- Each user mints, lists and revokes their own tokens (`/api/v1/me/tokens*`); admins cannot manage other users' tokens.
- No TTL (`expires_at`), IP allowlist, refresh tokens or scope groups: explicit revoke only.
- `/me/tokens*` rejects Bearer auth (cookie session only), so a stolen token cannot rotate itself.

## Code locations

| Concern | File |
|---|---|
| Format, hash, scope helpers | [`apps/api/src/lib/api-tokens.ts`](../../../apps/api/src/lib/api-tokens.ts) |
| `narrowToTokenScopes` | [`apps/api/src/lib/rbac.ts`](../../../apps/api/src/lib/rbac.ts) |
| CRUD routes | [`apps/api/src/routes/me-tokens.ts`](../../../apps/api/src/routes/me-tokens.ts) |
| Table | [`packages/db/src/schema/player-api-tokens.ts`](../../../packages/db/src/schema/player-api-tokens.ts) |
| Web UI | `apps/web/src/app/(dashboard)/settings/tokens/page.tsx` (the create form is shown only to users whose `/me` permissions include `api_token:create`; everyone can list and revoke their tokens) |

## Token format and storage

```
sqp_<uuidv7>_<24 random bytes, base64url>
```

- The `sqp_` prefix lets gitleaks / GitHub secret scanning recognise the token.
- The uuid is the row `id` and appears as `audit_log.actor_token_id`.
- The DB stores only `sha256(plaintext)` as base64url (`token_hash`); plaintext is shown once, at creation.
- Table `player_api_tokens`: `id` (uuid PK), `steam_id64` (FK `players` ON DELETE CASCADE, indexed), `name` (not unique), `token_hash`, `scopes text[]` (application-validated subset of `PERMISSION_KEYS`, no DB CHECK), `last_used_at`, `created_at`, `revoked_at`.
- Revocation is soft (`revoked_at = now()`): the row must outlive its use because `audit_log.actor_token_id` references it.
- Limit: 25 non-revoked tokens per user (revoked rows do not count).

## Effective permissions

On every Bearer request the token row is read from Postgres (never cached, so revocation applies on the next request) and the owner's role context is loaded via `loadAuthContext()` (30 s auth cache). `narrowToTokenScopes(rolePerms, token.scopes)` then narrows the whole context:

- Catalogue permissions are `rolePerms ∩ token.scopes`, recomputed per request, so a demotion shrinks the token immediately (within the 30 s cache).
- A role flag or live-Squad permission survives only when every catalogue key it gates is delegated: `canEditRoles` needs `role:create`+`role:edit`+`role:delete`, `canAssignRoles` needs `user:manage_roles`, `canManageIntegrations` needs `integration:manage`, `canViewIps` needs `player:view_ips`, `combatView` needs `combat:view` (#256), Squad `kick` needs `mod:kick`+`mod:warn`, Squad `ban` needs `mod:ban_temp`+`mod:ban_perm`+`mod:unban`.
- Flags and Squad permissions with no catalogue key (`isOwner`, `canManageBanSources`, `canManageClans`, `canManageMedia`, Squad `chat`/`changemap`, ...) are never delegated, so such routes (deleting another operator's media or media link, editing or deleting another operator's timecode, ban sources, map changes, broadcasts, ...) are unreachable with a token (403); the other media routes need only `player:view`.
- `panelAccess` holds only while at least one scope is effective. If the owner no longer holds `panel_access`, the token does not authenticate (401); the row stays unrevoked, so restoring the role restores the token.

## Routes

All three are cookie-only (Bearer gets 401).

| Route | Behaviour |
|---|---|
| `GET /api/v1/me/tokens` | Lists the caller's tokens: `id, name, scopes, last_used_at, created_at, revoked_at`; never plaintext or hash. |
| `POST /api/v1/me/tokens` | Requires `api_token:create` (403 otherwise). Body `{name (trimmed, 1..100), scopes: PermissionKey[]}`; `scopes` must be `⊆ caller.permissions` (empty allowed). 201 returns `{id, name, scopes, created_at, plaintext}` once. Audit `user.api_token.create` / `api_token`. |
| `DELETE /api/v1/me/tokens/:id` | Soft revoke; 200 `{ok: true}`, repeat call `{ok: true, already_revoked: true}`. Audit `user.api_token.revoke`. |

Errors: 401 `unauthenticated`; `POST` 409 `{error: "too_many_active_tokens", limit: 25}`, 422 `{error: "invalid_scopes", unknown: [...], not_granted: [...]}`; `DELETE` 404 `token_not_found` (also for another user's token, to prevent enumeration).

## Bearer authentication

1. If the `__Host-sid` cookie is present, the cookie path runs and the Bearer header is ignored.
2. Otherwise a header matching `/^Bearer\s+(\S+)$/` whose token passes `looksLikeApiToken` (shape check, skips the DB for garbage) is looked up by `token_hash` with `revoked_at IS NULL`.
3. The owner's permissions are loaded and narrowed as above; `req.user` and `req.apiTokenId` (forwarded to `audit_log.actor_token_id`) are set.
4. `last_used_at` is updated at most once per 60 s per token (Redis `SETNX api-token-touch:{id} EX 60`).
5. The normal RBAC gate runs on `req.user.permissions`.

A revoked or unknown token, or one whose owner lost `panel_access`, leaves `req.user` unset (RBAC-gated routes return 401); a route needing a role flag or Squad permission the token was not delegated returns 403.

Helpers in `lib/api-tokens.ts`: `mintApiToken`, `hashApiToken`, `looksLikeApiToken`, `extractBearerToken`, `validateScopesSubset`, `intersectScopes`, `API_TOKEN_PREFIX = 'sqp_'`, `API_TOKEN_TOUCH_THROTTLE_SECONDS = 60`.

## Troubleshooting

- **401 with a valid-looking token**: the `__Host-sid` cookie is also sent (cookie wins; if it is expired there is no auth at all); the token is revoked (`SELECT revoked_at FROM player_api_tokens WHERE id = ...`); the header is malformed or the prefix mistyped; or the owner lost `panel_access`.
- **403 right after a demotion**: scopes are intersected with the owner's current role permissions; mint a new token after the role is restored.
- **`last_used_at` not updating**: throttled to once per 60 s per token by design.
- **Audit trail**: `SELECT created_at, action_type, target_id, actor_token_id, status_code FROM audit_log WHERE actor_token_id = '<id>' ORDER BY created_at DESC`. Plaintext and hash are never logged.

## Testing

Unit tests in `apps/api/test/api-tokens.test.ts`; integration (real Postgres + Redis) in `me-tokens.test.ts`, `auth-bearer.test.ts` and `security/api-token-scope.test.ts`. See [testing](../../development/testing.md) and [local test setup](../../development/local-test-setup.md). The 30 s permission-cache lag after a demotion is accepted and matches cookie sessions.

## Related

- [rbac](../rbac/README.md) and [architecture/rbac.md](../../architecture/rbac.md) — permission model.
- [Reading player data from an external tool](../api/external-read-api.md) — the read endpoints a token can reach.
- [api](../api/README.md) — Bearer mention in the conventions.
