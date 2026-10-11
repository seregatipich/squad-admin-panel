import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS_FOLDER } from './isolated-database.js';

/** A migration found by its slug, with the journal entry that precedes it. */
export interface MigrationBySlug {
  /** Journal tag, e.g. `0145_enum_and_port_checks`. */
  tag: string;
  /** Journal tag of the migration before it: the schema a database had just before it. */
  previousTag: string;
  /** The migration's SQL text. */
  sql: string;
}

/**
 * Looks a migration up by the slug of its file name instead of its number, so a
 * test of one migration keeps working when the file is renumbered while
 * branches that each added a migration are merged.
 *
 * @param slug - File name without the `NNNN_` prefix, e.g. `enum_and_port_checks`.
 * @returns The migration's tag, the tag before it in the journal and its SQL.
 * @throws If no journal entry carries the slug, or it is the first entry.
 */
export function migrationBySlug(slug: string): MigrationBySlug {
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ tag: string }> };
  const index = journal.entries.findIndex((entry) => entry.tag.replace(/^\d+_/, '') === slug);
  const entry = journal.entries[index];
  const previous = journal.entries[index - 1];
  if (!entry || !previous) throw new Error(`no migration with slug ${slug} after the first entry`);
  return {
    tag: entry.tag,
    previousTag: previous.tag,
    sql: readFileSync(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), 'utf8'),
  };
}
