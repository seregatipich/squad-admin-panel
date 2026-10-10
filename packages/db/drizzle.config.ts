import { defineConfig } from 'drizzle-kit';

// `generate` diffs the schema against the latest snapshot in `drizzle/meta`, so it needs no
// database; only `studio` connects, and it fails on its own when DATABASE_URL is missing.
const url = process.env.DATABASE_URL;

export default defineConfig({
  dialect: 'postgresql',
  schema: './dist/schema/index.js',
  out: './drizzle',
  ...(url ? { dbCredentials: { url } } : {}),
  strict: true,
  verbose: true,
});
