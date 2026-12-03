/*
 * HAND-WRITTEN DTOs (adaptation plan §3.1, variant B). The backend's OpenAPI
 * document carries no body schemas yet, so these mirror the Rust structs of
 * garnison-backend dev @ cd25f66 field by field (file:line next to each type).
 * RECONCILE: once `pnpm --filter @squad/api-client generate` produces
 * `src/generated/openapi.d.ts` with schemas, replace each type with
 * `components['schemas'][...]` and keep only the guards.
 */
import type { Page } from './page.js';

/** UUID string (servers, sessions, service accounts). */
export type Uuid = string;
/** ISO-8601 UTC timestamp, as chrono serialises `DateTime<Utc>`. */
export type IsoDateTime = string;

/** The permission catalog, `crates/panel/src/core/permissions.rs:131` (44 codes, catalog order). */
export const PERMISSIONS = [
  'api_token:create',
  'service_accounts:manage',
  'roles:read',
  'roles:assign',
  'roles:manage',
  'servers:read',
  'servers:control',
  'servers:config',
  'servers:manage',
  'players:read',
  'players:view_ip',
  'players:erase',
  'moderation:command',
  'moderation:map',
  'moderation:bulk',
  'moderation:revert',
  'bans:read',
  'bans:write',
  'bans:rules_manage',
  'alts:read',
  'alts:manage',
  'marks:read',
  'marks:write',
  'marks:types_manage',
  'notes:read',
  'notes:write',
  'reports:read',
  'reports:manage',
  'media:read',
  'media:write',
  'whitelist:manage',
  'history:read',
  'history:view_ip',
  'history:export',
  'matches:read',
  'stats:manage',
  'clans:read',
  'clans:manage',
  'automation:manage',
  'alerts:read',
  'alerts:manage',
  'integrations:manage',
  'ops:read',
  'ops:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);
/** Narrows a string to a known {@link Permission}; codes added by a newer backend fail it. */
export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && PERMISSION_SET.has(value);
}

/** `features/auth/types.rs:18` `CallerKind`. */
export type CallerKind = 'session' | 'player_token' | 'service_account';

/** `features/auth/types.rs:29` `PlayerView`. `id` is a Rust `i64`. */
export interface PlayerView {
  readonly id: number;
  readonly steam_id: string | null;
  readonly eos_id: string | null;
  readonly name: string | null;
}

/** `features/auth/types.rs:42` `CurrentSessionView`. */
export interface CurrentSessionView {
  readonly id: Uuid;
  readonly login_at: IsoDateTime;
  /** Until when `dangerous` permissions work without a new Steam login. */
  readonly dangerous_until: IsoDateTime;
}

/** `features/auth/types.rs:53` `ServiceAccountView`. */
export interface ServiceAccountView {
  readonly id: Uuid;
  readonly name: string;
}

/** `features/auth/types.rs:62` `DiscordLinkView` (read only; the panel does not link Discord). */
export interface DiscordLinkView {
  readonly discord_user_id: string;
  readonly linked_at: IsoDateTime;
}

/** `GET /me` — `features/auth/types.rs:71` `MeView`. */
export interface MeView {
  readonly kind: CallerKind;
  readonly player: PlayerView | null;
  readonly session: CurrentSessionView | null;
  readonly service_account: ServiceAccountView | null;
  readonly discord: DiscordLinkView | null;
}

/** `core/permissions.rs:281` `PermissionGrant`: `servers: null` means global. */
export interface PermissionGrant {
  readonly permission: Permission;
  readonly servers: readonly Uuid[] | null;
}

/** `core/permissions.rs:61` `RoleKind`. */
export type RoleKind = 'staff' | 'special';

/** `features/roles/types.rs:117` `AssignmentView`. */
export interface AssignmentView {
  readonly id: number;
  readonly player_id: number;
  readonly steam_id: string | null;
  readonly eos_id: string | null;
  readonly player_name: string | null;
  readonly role_id: number;
  readonly role_name: string;
  readonly role_kind: RoleKind;
  readonly rank: number | null;
  readonly server_id: Uuid | null;
  readonly expires_at: IsoDateTime | null;
  readonly active: boolean;
  readonly granted_by_player_id: number | null;
  readonly granted_by_service_account_id: Uuid | null;
  readonly comment: string | null;
  readonly created_at: IsoDateTime;
}

/** `GET /me/permissions` — `features/roles/types.rs:25` `MyPermissionsView`. */
export interface MyPermissionsView {
  readonly permissions: readonly PermissionGrant[];
  /** Dangerous permissions held but usable only after a new Steam login. */
  readonly reauth_required: readonly Permission[];
  readonly roles: readonly AssignmentView[];
}

/** Body of `POST /setup/claim-token` — `features/auth/types.rs:9`. */
export interface ClaimTokenRequest {
  readonly token: string;
}

/** A paginated list of `T`. */
export type PageOf<T> = Page<T>;

// ---- guards: check the fields the shell dereferences, not every field ----

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
const isCallerKind = (value: unknown): value is CallerKind =>
  value === 'session' || value === 'player_token' || value === 'service_account';

function isPlayerView(value: unknown): value is PlayerView {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    isNullableString(value.steam_id) &&
    isNullableString(value.name)
  );
}

/** Checks a `GET /me` body. */
export function isMeView(value: unknown): value is MeView {
  return (
    isRecord(value) &&
    isCallerKind(value.kind) &&
    (value.player === null || isPlayerView(value.player)) &&
    (value.session === null ||
      (isRecord(value.session) && typeof value.session.login_at === 'string'))
  );
}

function isGrant(value: unknown): value is { permission: string; servers: string[] | null } {
  return (
    isRecord(value) &&
    typeof value.permission === 'string' &&
    (value.servers === null ||
      (Array.isArray(value.servers) && value.servers.every((id) => typeof id === 'string')))
  );
}

/**
 * Checks a `GET /me/permissions` body. Unknown permission codes (a newer
 * backend) do not fail it; {@link knownGrants} drops them.
 */
export function isMyPermissionsView(value: unknown): value is MyPermissionsView {
  return (
    isRecord(value) &&
    Array.isArray(value.permissions) &&
    value.permissions.every(isGrant) &&
    Array.isArray(value.reauth_required) &&
    value.reauth_required.every((code) => typeof code === 'string') &&
    Array.isArray(value.roles)
  );
}

/** The grants whose permission this client knows. */
export function knownGrants(view: MyPermissionsView): PermissionGrant[] {
  return view.permissions.filter((grant) => isPermission(grant.permission));
}

/** Role assignments in force; `roles` also lists expired and revoked ones (`active: false`). */
export function activeRoles(view: MyPermissionsView): readonly AssignmentView[] {
  return view.roles.filter((role) => role.active);
}
