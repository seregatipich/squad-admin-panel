import { createHash } from 'node:crypto';

/**
 * Everything an edit of a role can change, as {@link roleEtag} hashes it. The
 * `roles` table has no `updated_at`, so the role editor's optimistic
 * concurrency (`PUT /api/v1/roles/:id` with `expected_etag`, #157) compares
 * this state instead of a timestamp.
 */
export interface RoleEtagState {
  name: string;
  color: string;
  description: string | null;
  /** Every boolean flag column of the role, keyed by column name. */
  flags: Readonly<Record<string, boolean>>;
  /** Explicit `role_permissions` keys, in any order. */
  panelPermissions: readonly string[];
  /** `role_squad_permissions` keys, in any order. */
  squadPermissions: readonly string[];
}

/**
 * A stable fingerprint of a role's editable state: equal states give equal
 * tags whatever the order of their flags and permission lists, and any change
 * to a name, colour, description, flag or permission gives a new one.
 * Derived data such as the assigned-player count is not part of the state.
 *
 * @param state - The role's current state.
 * @returns An opaque 22-character base64url tag (128 bits of SHA-256).
 */
export function roleEtag(state: RoleEtagState): string {
  const flags = Object.keys(state.flags)
    .sort()
    .map((key) => [key, state.flags[key] === true]);
  const canonical = JSON.stringify([
    state.name,
    state.color,
    state.description,
    flags,
    [...state.panelPermissions].sort(),
    [...state.squadPermissions].sort(),
  ]);
  return createHash('sha256').update(canonical).digest('base64url').slice(0, 22);
}
