import type { Sql } from 'postgres';

/** Roles already warned about by this process; the warning is logged once per role. */
const warnedRoles = new Set<string>();

interface RoleFinding {
  role: string;
  superuser: boolean;
  ownsAuditTables: boolean;
}

/**
 * Warns, once per process, when the connection runs as a role that can switch off the append-only
 * guarantees of `audit_log` and `config_versions`: a superuser, or a role that owns (or inherits
 * ownership of) either table.
 *
 * @param sql - A connection as the role the process uses.
 * @param warn - Receives the warning text; called at most once per role.
 * @see docs/operations/migrations.md, "Least-privilege database role"
 */
export async function warnIfPrivilegedRole(
  sql: Sql,
  warn: (message: string) => void,
): Promise<void> {
  let finding: RoleFinding | undefined;
  try {
    const [row] = await sql<RoleFinding[]>`
      SELECT current_user::text AS role,
             coalesce((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false) AS "superuser",
             coalesce((
               SELECT bool_or(pg_has_role(current_user, relowner, 'USAGE'))
               FROM pg_class
               WHERE oid IN (to_regclass('audit_log'), to_regclass('config_versions'))
             ), false) AS "ownsAuditTables"`;
    finding = row;
  } catch {
    return;
  }
  if (!finding || (!finding.superuser && !finding.ownsAuditTables)) return;
  if (warnedRoles.has(finding.role)) return;
  warnedRoles.add(finding.role);

  const reason = finding.superuser ? 'a superuser' : 'the owner of audit_log/config_versions';
  warn(
    `database role "${finding.role}" is ${reason}: it can disable the append-only triggers of ` +
      'audit_log and config_versions. Set PANEL_DB_USER and PANEL_DB_PASSWORD so the stack ' +
      'connects as the least-privilege role (docs/operations/migrations.md, "Least-privilege database role").',
  );
}
