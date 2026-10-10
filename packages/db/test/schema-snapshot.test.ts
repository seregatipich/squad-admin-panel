import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema/index.js';

/**
 * The Drizzle snapshot (`drizzle/meta/<idx>_snapshot.json`) is what `pnpm db:generate` diffs
 * the TypeScript schema against. These tests keep it honest: a schema edit without a
 * migration run through `db:generate` (or `db:generate <slug> --custom` for hand-written SQL)
 * leaves the snapshot behind and makes the next generated migration contain an unrelated diff.
 */
const META_DIR = join(import.meta.dirname, '..', 'drizzle', 'meta');

const journal = JSON.parse(readFileSync(join(META_DIR, '_journal.json'), 'utf8')) as {
  entries: { idx: number }[];
};
const lastIdx = journal.entries.length - 1;
const snapshotName = (idx: number) => `${String(idx).padStart(4, '0')}_snapshot.json`;

describe('drizzle snapshot', () => {
  it('has a snapshot for the last journal entry', () => {
    expect(journal.entries[lastIdx]?.idx).toBe(lastIdx);
    expect(readdirSync(META_DIR)).toContain(snapshotName(lastIdx));
  });

  it('describes the TypeScript schema exactly: db:generate would produce nothing', async () => {
    const snapshot = JSON.parse(readFileSync(join(META_DIR, snapshotName(lastIdx)), 'utf8'));

    const statements = await generateMigration(snapshot, generateDrizzleJson(schema));

    expect(statements).toEqual([]);
  });
});
