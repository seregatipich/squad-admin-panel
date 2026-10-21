/**
 * weapon-alias-evidence.test.ts — every weapon alias needs a documented second source.
 *
 * `WEAPON_ALIASES` maps an engine id to the icon of the same weapon in another
 * loadout. Issue #174 requires that each such equivalence is backed by evidence
 * beyond the similar name, kept in the "Alias evidence" section of
 * docs/components/web/game-assets.md. This test reads that section, so an alias
 * cannot be added, retargeted or left behind without its row, and the ids that
 * are excluded for lack of a second source cannot start resolving unnoticed.
 *
 * Run: `pnpm exec tsx --test scripts/weapon-alias-evidence.test.ts`
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WEAPON_ALIASES } from '../apps/web/src/lib/asset-manifest.ts';
import { weaponIconSrc } from '../apps/web/src/lib/squad-assets.ts';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const DOCUMENT = path.join(REPOSITORY_ROOT, 'docs/components/web/game-assets.md');

const EVIDENCE_KINDS = ['record', 'launcher', 'name'];

interface EvidenceRow {
  engineIds: string[];
  icon: string;
  kind: string;
  source: string;
}

/** Cells of one Markdown table row, without the outer pipes. */
function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** Every `code span` of a table cell. */
function codeSpans(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] as string);
}

/** The body of the `## Alias evidence` section of the document. */
function aliasEvidenceSection(document: string): string[] {
  const lines = document.split('\n');
  const start = lines.indexOf('## Alias evidence');
  assert.notEqual(start, -1, 'game-assets.md has no "## Alias evidence" section');
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith('## '));
  return lines.slice(start + 1, length === -1 ? undefined : start + 1 + length);
}

/** Rows of the table whose header starts with `header`, header and separator excluded. */
function tableRows(section: string[], header: string): string[][] {
  const start = section.findIndex((line) => line.startsWith(header));
  assert.notEqual(start, -1, `no table headed "${header}"`);
  const rows: string[][] = [];
  for (const line of section.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    rows.push(tableCells(line));
  }
  return rows;
}

/** Reads the evidence table: ids, icon, kind and source of each row. */
function parseEvidenceRows(document: string): EvidenceRow[] {
  return tableRows(aliasEvidenceSection(document), '| Engine ids |').map((cells) => ({
    engineIds: codeSpans(cells[0] ?? ''),
    icon: codeSpans(cells[1] ?? '')[0] ?? '',
    kind: codeSpans(cells[2] ?? '')[0] ?? '',
    source: cells[3] ?? '',
  }));
}

/** Reads the ids of the table of aliases that stay excluded. */
function parseExcludedIds(document: string): string[] {
  return tableRows(aliasEvidenceSection(document), '| Engine id |').flatMap((cells) =>
    codeSpans(cells[0] ?? ''),
  );
}

describe('weapon alias evidence (issue #174)', () => {
  const document = readFileSync(DOCUMENT, 'utf8');
  const rows = parseEvidenceRows(document);
  const documentedIds = rows.flatMap((row) => row.engineIds);

  it('has a row for every alias of the manifest', () => {
    const undocumented = Object.keys(WEAPON_ALIASES).filter((id) => !documentedIds.includes(id));
    assert.deepEqual(undocumented, []);
  });

  it('has no row for an id that is not an alias, and no id twice', () => {
    const stale = documentedIds.filter((id) => !(id in WEAPON_ALIASES));
    assert.deepEqual(stale, []);
    const repeated = documentedIds.filter((id, index) => documentedIds.indexOf(id) !== index);
    assert.deepEqual(repeated, []);
  });

  it('names in each row the icon the manifest gives every id of the row', () => {
    const wrong = rows.flatMap((row) =>
      row.engineIds
        .filter((id) => WEAPON_ALIASES[id] !== row.icon)
        .map((id) => `${id}: row says ${row.icon}, manifest says ${WEAPON_ALIASES[id]}`),
    );
    assert.deepEqual(wrong, []);
  });

  it('gives each row a known kind and a written source', () => {
    for (const row of rows) {
      assert.ok(
        EVIDENCE_KINDS.includes(row.kind),
        `${row.engineIds[0]}: unknown kind "${row.kind}"`,
      );
      assert.ok(row.source.length > 0, `${row.engineIds[0]}: empty source`);
    }
  });

  it('keeps the ids without a second source out of the manifest', () => {
    const excluded = parseExcludedIds(document);
    assert.ok(excluded.length > 0, 'the excluded table is empty or unreadable');
    for (const id of excluded) {
      assert.equal(id in WEAPON_ALIASES, false, `${id} is aliased but documented as excluded`);
      assert.equal(weaponIconSrc(`BP_${id}`), null, `${id} resolves to an icon`);
    }
  });
});
