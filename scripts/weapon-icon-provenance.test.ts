/**
 * weapon-icon-provenance.test.ts — the committed weapon icons are the files the provenance tables describe.
 *
 * The "Provenance and licence" section of docs/components/web/game-assets.md lists,
 * for every icon imported for issue #174 (the 14 black-only upstream icons and the
 * 26 game HUD textures of option C), the sha256 of the committed `.webp`. Without a
 * check, replacing a file leaves the tables claiming a source the bytes no longer
 * have. This test hashes every listed file in `apps/web/public/weapons` and compares.
 *
 * Run: `pnpm exec tsx --test scripts/weapon-icon-provenance.test.ts`
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const DOCUMENT = path.join(REPOSITORY_ROOT, 'docs/components/web/game-assets.md');
const WEAPONS_DIRECTORY = path.join(REPOSITORY_ROOT, 'apps/web/public/weapons');

/** Headers of the two provenance tables: the game textures of option C, then the upstream black-only icons. */
const TABLE_HEADERS = ['| Slug | Game texture', '| Slug | Upstream path'];

interface ProvenanceRow {
  slug: string;
  sha256: string;
}

/** Cells of one Markdown table row, without the outer pipes. */
function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** The body of the `## Provenance and licence` section of the document. */
function provenanceSection(document: string): string[] {
  const lines = document.split('\n');
  const start = lines.indexOf('## Provenance and licence');
  assert.notEqual(start, -1, 'game-assets.md has no "## Provenance and licence" section');
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith('## '));
  return lines.slice(start + 1, length === -1 ? undefined : start + 1 + length);
}

/** Slug and sha256 of every row of the table headed `header`; the slug is the first code span, the sha256 the last cell. */
function provenanceRows(section: string[], header: string): ProvenanceRow[] {
  const start = section.findIndex((line) => line.startsWith(header));
  assert.notEqual(start, -1, `no table headed "${header}"`);
  const rows: ProvenanceRow[] = [];
  for (const line of section.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    const cells = tableCells(line);
    const slug = /^`([^`]+)`$/.exec(cells[0] ?? '')?.[1];
    const sha256 = /^`([0-9a-f]{64})`$/.exec(cells[cells.length - 1] ?? '')?.[1];
    assert.ok(slug && sha256, `unreadable provenance row: ${line.slice(0, 80)}`);
    rows.push({ slug, sha256 });
  }
  return rows;
}

/** Lines describing every listed icon of `directory` that is missing or whose sha256 differs from its row. */
function mismatchedIcons(rows: ProvenanceRow[], directory: string): string[] {
  return rows.flatMap(({ slug, sha256 }) => {
    const file = path.join(directory, `${slug}.webp`);
    let actual: string;
    try {
      actual = createHash('sha256').update(readFileSync(file)).digest('hex');
    } catch {
      return [`${slug}.webp is missing`];
    }
    return actual === sha256 ? [] : [`${slug}.webp: table says ${sha256}, file is ${actual}`];
  });
}

describe('weapon icon provenance (issue #174)', () => {
  const section = provenanceSection(readFileSync(DOCUMENT, 'utf8'));
  const tables = TABLE_HEADERS.map((header) => provenanceRows(section, header));
  const rows = tables.flat();

  it('reads both provenance tables', () => {
    for (const [index, table] of tables.entries()) {
      assert.ok(table.length > 0, `the table headed "${TABLE_HEADERS[index]}" has no rows`);
    }
  });

  it('lists no slug twice', () => {
    const slugs = rows.map((row) => row.slug);
    const repeated = slugs.filter((slug, index) => slugs.indexOf(slug) !== index);
    assert.deepEqual(repeated, []);
  });

  it('matches the sha256 of every listed icon to the committed file', () => {
    assert.deepEqual(mismatchedIcons(rows, WEAPONS_DIRECTORY), []);
  });

  it('notices a listed icon replaced with other bytes', () => {
    const scratch = mkdtempSync(path.join(tmpdir(), 'weapon-provenance-'));
    try {
      for (const { slug } of rows) {
        copyFileSync(
          path.join(WEAPONS_DIRECTORY, `${slug}.webp`),
          path.join(scratch, `${slug}.webp`),
        );
      }
      assert.deepEqual(mismatchedIcons(rows, scratch), []);
      writeFileSync(path.join(scratch, 'mg3.webp'), Buffer.from('not the game texture'));
      const mismatches = mismatchedIcons(rows, scratch);
      assert.equal(mismatches.length, 1);
      assert.match(mismatches[0] ?? '', /^mg3\.webp: table says /);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
