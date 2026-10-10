import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type JournalEntry,
  nextMigrationNumber,
  renumberGenerated,
} from '../src/generate-migration.js';

function entry(idx: number, tag: string): JournalEntry {
  return { idx, version: '7', when: 1_700_000_000_000 + idx, tag, breakpoints: true };
}

describe('nextMigrationNumber', () => {
  it('is one past the highest file number, not the file count', () => {
    expect(nextMigrationNumber(['0000_init.sql', '0049_late.sql', '0050_a.sql', 'meta'])).toBe(51);
  });

  it('ignores snapshots, the journal and non-sql files', () => {
    expect(nextMigrationNumber(['0007_snapshot.json', '_journal.json', '0003_x.md'])).toBe(0);
  });

  it('starts at zero for an empty directory', () => {
    expect(nextMigrationNumber([])).toBe(0);
  });
});

describe('renumberGenerated', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'renumber-'));
    mkdirSync(join(dir, 'meta'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function writeJournal(entries: JournalEntry[]): void {
    const journal = { version: '7', dialect: 'postgresql', entries };
    writeFileSync(join(dir, 'meta', '_journal.json'), `${JSON.stringify(journal, null, 2)}\n`);
  }

  function readJournal(): { raw: string; entries: JournalEntry[] } {
    const raw = readFileSync(join(dir, 'meta', '_journal.json'), 'utf8');
    return { raw, entries: JSON.parse(raw).entries };
  }

  it('moves the generated file to the next free file number and fixes its journal tag', () => {
    // Journal position 2 but file numbers already at 9: drizzle-kit names the file 0002_*.
    writeFileSync(join(dir, '0000_init.sql'), '');
    writeFileSync(join(dir, '0009_old.sql'), '');
    writeJournal([entry(0, '0000_init'), entry(1, '0009_old'), entry(2, '0002_add_column')]);
    writeFileSync(join(dir, '0002_add_column.sql'), 'ALTER TABLE t ADD COLUMN c text;');

    expect(renumberGenerated(dir, 2)).toBe('0010_add_column');

    expect(readdirSync(dir).sort()).toEqual([
      '0000_init.sql',
      '0009_old.sql',
      '0010_add_column.sql',
      'meta',
    ]);
    expect(readFileSync(join(dir, '0010_add_column.sql'), 'utf8')).toBe(
      'ALTER TABLE t ADD COLUMN c text;',
    );
    const { raw, entries } = readJournal();
    expect(entries.map((e) => e.tag)).toEqual(['0000_init', '0009_old', '0010_add_column']);
    expect(entries[2]?.idx).toBe(2);
    expect(raw.endsWith('}\n')).toBe(true);
  });

  it('returns null and touches nothing when drizzle-kit added no entry', () => {
    writeFileSync(join(dir, '0000_init.sql'), '');
    writeJournal([entry(0, '0000_init')]);
    const before = readJournal().raw;

    expect(renumberGenerated(dir, 1)).toBeNull();

    expect(readJournal().raw).toBe(before);
    expect(readdirSync(dir).sort()).toEqual(['0000_init.sql', 'meta']);
  });

  it('refuses to guess when more than one entry appeared', () => {
    writeJournal([entry(0, '0000_init'), entry(1, '0001_a'), entry(2, '0002_b')]);

    expect(() => renumberGenerated(dir, 1)).toThrow('expected one new journal entry, found 2');
  });
});
