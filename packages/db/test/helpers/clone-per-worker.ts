/**
 * Vitest setup file: points `DATABASE_URL` and `TEST_DATABASE_URL` at this worker slot's clone of
 * the run's package template (see `package-template.ts`).
 */
import { inject } from 'vitest';
import { clonePackageTestDatabase } from './isolated-database.js';

const templateUrl = inject('squadPackageTemplateUrl');
if (templateUrl === undefined) {
  // Without the template the files would run in parallel against one shared database, the very
  // collision this setup exists to prevent.
  throw new Error(
    'clone-per-worker.ts needs a globalSetup that calls setupPackageTemplateDatabase()',
  );
}
if (templateUrl) {
  const clone = await clonePackageTestDatabase(
    templateUrl,
    `w${process.env.VITEST_POOL_ID ?? '1'}`,
  );
  process.env.DATABASE_URL = clone.url;
  process.env.TEST_DATABASE_URL = clone.url;
}
