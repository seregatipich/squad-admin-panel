import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { appRoleFromEnv, provisionAppRole } from './app-role.js';
import { migrationSessionTimeouts, sessionTimeoutParameters } from './client.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
// Validate before touching the database so a typo fails the deploy up front.
const appRole = appRoleFromEnv(process.env);

const timeouts = migrationSessionTimeouts(process.env);

// Migrations may rewrite or index large tables: no statement or
// idle-in-transaction timeout, whatever the role or database defaults say. The
// lock timeout is finite (MIGRATE_LOCK_TIMEOUT_MS) so a migration queued behind
// a long transaction fails the deploy instead of blocking it.
const sql = postgres(url, { max: 1, connection: sessionTimeoutParameters(timeouts) });
const db = drizzle(sql);

await migrate(db, { migrationsFolder: './drizzle' });
console.log('migrations applied');
if (appRole) {
  await provisionAppRole(sql, appRole);
  console.log(`application role ${appRole.role} provisioned`);
}
await sql.end();
