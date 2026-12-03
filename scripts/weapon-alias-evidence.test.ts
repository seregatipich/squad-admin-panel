/**
 * weapon-alias-evidence.test.ts — every weapon alias needs documented evidence.
 *
 * `WEAPON_ALIASES` maps an engine id to the icon the game gives that class. Issue #174
 * requires that each such equivalence is backed by evidence beyond the similar name: since
 * the game client became available (build 26005399) that is the HUD texture the class's
 * blueprint names, kept in the "Alias evidence" section of
 * docs/components/web/game-assets-client-evidence.md. This test reads that section, so an alias
 * cannot be added, retargeted or left behind without its row, and the ids that are excluded
 * for lack of evidence (that document and docs/components/web/game-assets.md) cannot start
 * resolving unnoticed.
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
const CLIENT_DOCUMENT = path.join(
  REPOSITORY_ROOT,
  'docs/components/web/game-assets-client-evidence.md',
);

/**
 * The only evidence kinds the documents accept: the blueprint of the class names the
 * HUD texture, set by the class or inherited from a parent blueprint (`client`); the
 * class sets none, so the game draws the default of the generic base it inherits
 * (`client-default`); the blueprints that fire a round all name one HUD texture
 * (`launcher`) or are one weapon whose icon shows that round (`round`); a placed object
 * whose game icon is the object's (`object`); a round of an older build that only
 * changed the tracer colour of an ammunition the game has one icon for (`ammo`). A name
 * shared by the id and the icon is not evidence (issue #174, acceptance criterion 5).
 */
const EVIDENCE_KINDS = ['client', 'client-default', 'launcher', 'round', 'object', 'ammo'];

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

/** The body of the section of the document titled `title`. */
function section(document: string, title: string): string[] {
  const lines = document.split('\n');
  const start = lines.indexOf(title);
  assert.notEqual(start, -1, `no "${title}" section`);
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

/** Reads the evidence table of the client evidence document: ids, icon, kind and source of each row. */
function parseEvidenceRows(document: string): EvidenceRow[] {
  return tableRows(section(document, '## Alias evidence'), '| Engine ids |').map((cells) => ({
    engineIds: codeSpans(cells[0] ?? ''),
    icon: codeSpans(cells[1] ?? '')[0] ?? '',
    kind: codeSpans(cells[2] ?? '')[0] ?? '',
    source: cells[3] ?? '',
  }));
}

/** Reads the ids of the table of ids that stay without an icon (client evidence document only). */
function parseExcludedIds(document: string, clientDocument: string): string[] {
  assert.equal(
    section(document, '## Alias evidence').some((line) => line.startsWith('| Engine id |')),
    false,
    'game-assets.md lists excluded ids again; they belong in the client evidence document',
  );
  return tableRows(
    section(clientDocument, '## Ids that stay without an icon'),
    '| Engine id |',
  ).flatMap((cells) => codeSpans(cells[0] ?? ''));
}

/**
 * Ids that the earlier review left without an icon because their only link to it was the
 * shared name, and for which the game client still has no proof (a placeholder default, or no
 * blueprint with a HUD texture). Ids the client settled (`DShK_Technical_Shield`, `Deployable_IED`,
 * `BMP2_2A42_AP`, ...) have a row in the client evidence document instead.
 */
const REMOVED_FOR_LACK_OF_EVIDENCE: string[] = [];

/**
 * Ids that stayed without an icon until 2026-10-27 because the game draws only a generic
 * default for them, or because the log names a round that several variants of one weapon fire.
 * The Owner asked for an icon wherever the game shows one, so each now has a row of kind
 * `client-default`, `round` or `object`, and none of them may fall back into an excluded table.
 */
const SETTLED_BY_WHAT_THE_GAME_DRAWS = [
  'Bayonet2000',
  'C13Frag',
  'L131A1',
  '2A46M_AP',
  'EmplacedM2_Weapon_ACOG',
  'Kornet_Proj2',
  'Kornet_Safir_Weapon',
  'Deployable_M112_C4Explosive_Timed',
  'Razorwire_Dirty_2',
  'M72A7_Rocket_Proj2',
  'RPG7_Frag_Proj2',
  'RPG7_Heat_Proj2',
  'RPG7_Tandem_Heat_Proj2',
];

/** Ids that the review of 2026-10-23 excluded and the game client then settled: the evidence moved to a `client` row. */
const SETTLED_BY_THE_CLIENT = [
  'DShK_Technical_Shield',
  'Deployable_IED',
  'Deployable_TM62Mine',
  'Deployable_M15Mine',
  'M1126_CROWS_M2',
  'BMP2_2A42_AP',
  'BTR80_RUS_KPVT',
  'TOW_Proj',
  'S5_Proj2',
  'Projectile_30mm_HE',
  'Projectile_125mm_Frag',
];

/**
 * Rounds that different weapons fire (the Konkurs round from a Kornet and from a TOW
 * texture; the SMAW and M3 MAAWS HEAT round; the 7.62 mm bullet of dozens of rifles and
 * machine guns), so the round does not say which weapon it was; they stay excluded. Rounds
 * that only variants of one weapon fire (`RPG7_*`, `M72A7_Rocket_Proj2`) are `round` rows.
 */
const SHARED_ROUNDS_WITH_DIFFERENT_ICONS = [
  'Konkurs_Proj2',
  'SMAW_Heat_Proj2',
  'Projectile_7_62mm',
];

describe('weapon alias evidence (issue #174)', () => {
  const document = readFileSync(DOCUMENT, 'utf8');
  const clientDocument = readFileSync(CLIENT_DOCUMENT, 'utf8');
  const rows = parseEvidenceRows(clientDocument);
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

  it('grounds each row in a display name or a HUD texture of the client build', () => {
    for (const row of rows) {
      assert.ok(
        /"[^"]+"|HUD texture/.test(row.source),
        `${row.engineIds[0]}: the source cites neither a display name nor a HUD texture`,
      );
    }
  });

  it('gives a `client` row the HUD texture of a blueprint and a `launcher` row the blueprints that fire the round', () => {
    for (const row of rows) {
      assert.ok(
        /HUD texture `[^`]+`/.test(row.source) || /HUD textures `[^`]+`/.test(row.source),
        `${row.engineIds[0]}: no HUD texture cited`,
      );
      if (row.kind === 'client-default') {
        assert.ok(
          /inherited from `BP_(?:Generic|TankGun)[^`]*`/.test(row.source),
          `${row.engineIds[0]}: a client-default row names no generic base`,
        );
      }
      if (row.kind === 'launcher' || row.kind === 'round') {
        assert.ok(
          /`BP_[^`]+`/.test(row.source),
          `${row.engineIds[0]}: a launcher row names no firing blueprint`,
        );
      }
    }
  });

  it('rejects the name kind and any row that rests on the name alone', () => {
    for (const row of rows) {
      assert.notEqual(
        row.kind,
        'name',
        `${row.engineIds[0]}: a shared name is not a second source`,
      );
      assert.ok(
        !/not in the dump|name alone|shared name/i.test(row.source),
        `${row.engineIds[0]}: the source rests on the name`,
      );
    }
  });

  it('says in its own row that the icon of PKM_BTR-D is the NSV art, not a PKM', () => {
    const row = rows.find((candidate) => candidate.engineIds.includes('PKM_BTR-D'));
    assert.deepEqual(row?.engineIds, ['PKM_BTR-D']);
    assert.equal(row?.icon, 'nsv');
    assert.match(row?.source ?? '', /`BP_PKM_BTR-D`[^|]*`BP_Kord_Tigr`/);
    assert.match(row?.source ?? '', /NSV, not a PKM/);
  });

  it('moved the ids the client settled from the excluded tables to evidence rows', () => {
    const excluded = parseExcludedIds(document, clientDocument);
    for (const id of SETTLED_BY_THE_CLIENT) {
      assert.ok(documentedIds.includes(id), `${id} has no evidence row`);
      assert.equal(excluded.includes(id), false, `${id} is documented as excluded and as aliased`);
    }
  });

  it('gives an icon to the ids the game draws a default or one weapon for', () => {
    const excluded = parseExcludedIds(document, clientDocument);
    for (const id of SETTLED_BY_WHAT_THE_GAME_DRAWS) {
      assert.ok(documentedIds.includes(id), `${id} has no evidence row`);
      assert.equal(excluded.includes(id), false, `${id} is documented as excluded and as aliased`);
      assert.notEqual(weaponIconSrc(`BP_${id}`), null, `${id} does not resolve to an icon`);
    }
  });

  it('lists the ids removed for lack of evidence as excluded', () => {
    const excluded = parseExcludedIds(document, clientDocument);
    for (const id of REMOVED_FOR_LACK_OF_EVIDENCE) {
      assert.ok(excluded.includes(id), `${id} is not in the excluded table`);
      assert.equal(id in WEAPON_ALIASES, false, `${id} is aliased again`);
    }
  });

  it('keeps a round shared by launchers with different icons out of the manifest', () => {
    const excluded = parseExcludedIds(document, clientDocument);
    for (const id of SHARED_ROUNDS_WITH_DIFFERENT_ICONS) {
      assert.ok(excluded.includes(id), `${id} is not in the excluded table`);
      assert.equal(id in WEAPON_ALIASES, false, `${id} is aliased again`);
      assert.equal(weaponIconSrc(`BP_${id}`), null, `${id} resolves to an icon`);
    }
  });

  it('does not claim that every launcher of a documented round shows the icon', () => {
    const launcherRows = rows.filter((row) => row.kind === 'launcher');
    assert.ok(launcherRows.length > 0, 'the launcher rows are unreadable');
    for (const row of launcherRows) {
      assert.ok(
        !/\ball with HUD texture\b/i.test(row.source),
        `${row.engineIds[0]}: "all with HUD texture" is a claim about every record that fires the round, which this table does not list`,
      );
    }
  });

  it('keeps the ids without a second source out of the manifest', () => {
    const excluded = parseExcludedIds(document, clientDocument);
    assert.ok(excluded.length > 0, 'the excluded table is empty or unreadable');
    for (const id of excluded) {
      assert.equal(id in WEAPON_ALIASES, false, `${id} is aliased but documented as excluded`);
      assert.equal(weaponIconSrc(`BP_${id}`), null, `${id} resolves to an icon`);
    }
  });
});
