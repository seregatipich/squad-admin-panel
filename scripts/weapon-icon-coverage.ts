#!/usr/bin/env tsx
/**
 * weapon-icon-coverage.ts
 *
 * Reports how many of the weapon classes in `combat_events` resolve to an icon
 * in the web UI, and lists the most frequent classes that still have none, so
 * the gap does not have to be derived by hand (issue #174).
 *
 * Every class is resolved with the real `weaponIconSrc` of the web app, so the
 * numbers move exactly when `apps/web/src/lib/asset-manifest.ts` does. Classes
 * that intentionally have no icon (soldier pawns, generic projectiles, vehicle
 * wreck causes) are read from the table in
 * docs/components/web/game-assets.md ("Classes without an icon on purpose");
 * they are not gaps.
 *
 * Metrics (weights are `combat_events` rows with a non-null `weapon`):
 *   M1  resolved rows / non-pawn rows. The number to track.
 *   M2  resolved classes / non-pawn classes.
 *   M3  resolved rows / all rows. Legacy headline: pawn rows dominate the
 *       denominator because `death` rows carry the pawn class, so do not quote it.
 *   M4  M1 with the rows of intentionally-no-icon classes removed from the denominator.
 *   M5  ceiling of M1: the share of non-pawn rows that is not intentionally without an icon.
 *   M6  (resolved rows + rows of unresolved classes with a family glyph) / non-pawn rows:
 *       what the user sees something for. The family glyph (`weaponFamily`) is a generic
 *       fallback, not an icon of the weapon, so it never moves M1.
 *   M7  M6 over every row, pawn rows included: the share of rows that show an icon, a
 *       family glyph or a cause glyph (bleed-out, bullet, wreck). The 100 % target.
 *
 * A class resolves when the web app shows an image for it: its weapon icon
 * (`weaponIconSrc`) or, for a vehicle of the client build that is itself the
 * cause, the vehicle's map symbol (`vehicleCauseIconSrc`).
 *
 * The data comes from one read-only SELECT. `--csv <file>` replaces the
 * database with a snapshot of the same SELECT (`weapon,total,wounds,deaths`),
 * for example `scripts/fixtures/weapon-icon-coverage.csv`, so a run can be
 * reproduced without database access.
 *
 * Usage: DATABASE_URL=postgres://... pnpm weapon-icon-coverage [--top <n>]
 *        pnpm weapon-icon-coverage --csv scripts/fixtures/weapon-icon-coverage.csv [--top <n>]
 */

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { vehicleCauseIconSrc, weaponIconSrc } from '../apps/web/src/lib/squad-assets.ts';
import { type WeaponFamily, weaponFamily } from '../apps/web/src/lib/weapon-families.ts';

/** Combat rows that carry one weapon class, split by event type. */
export interface WeaponClassRow {
  weapon: string;
  total: number;
  wounds: number;
  deaths: number;
}

/** One line of the "Classes without an icon on purpose" table. */
export interface NoIconPattern {
  /** `pawn` classes leave every metric; `no-icon` classes leave M4 and M5 only. */
  kind: 'pawn' | 'no-icon';
  pattern: RegExp;
  /** The regular expression as written in the document. */
  source: string;
}

export type ClassKind = 'resolved' | 'pawn' | 'no-icon' | 'gap';

export interface ClassifiedRow extends WeaponClassRow {
  kind: ClassKind;
  /** The pattern that put the class in `pawn` or `no-icon`. */
  matchedPattern?: string;
  /** The family glyph a `gap` class gets, when its name clearly belongs to one. */
  family?: WeaponFamily;
}

export interface CoverageReport {
  classes: ClassifiedRow[];
  totals: Record<ClassKind, { classes: number; rows: number }>;
  /** The unresolved classes that get a family or cause glyph, in total, of them pawn rows, and per family. */
  glyph: {
    classes: number;
    rows: number;
    pawnRows: number;
    byFamily: Partial<Record<WeaponFamily, number>>;
  };
  /** Metrics as fractions; `null` when the denominator is zero. */
  metrics: {
    m1: number | null;
    /** M1 over `wound` rows only. */
    m1Wounds: number | null;
    m2: number | null;
    m3: number | null;
    m4: number | null;
    m5: number | null;
    m6: number | null;
    m7: number | null;
  };
  /** Unresolved, non-pawn, not intentionally iconless classes, most frequent first. */
  topGaps: ClassifiedRow[];
}

const DOCUMENT_PATH = new URL('../docs/components/web/game-assets.md', import.meta.url);
const PATTERN_SECTION_HEADING = '## Classes without an icon on purpose';
const PATTERN_ROW = /^\|\s*(pawn|no-icon)\s*\|\s*`([^`]+)`\s*\|/;
const CSV_HEADER = 'weapon,total,wounds,deaths';
const DEFAULT_TOP = 40;

/** Raised for invalid input; `main` prints the message and exits 2. */
export class CoverageInputError extends Error {}

/**
 * Reads the patterns of the "Classes without an icon on purpose" table of
 * game-assets.md: one row per pattern, `| kind | `regex` | ... |`, matched
 * case-insensitively against the stored weapon class.
 *
 * @param markdown - the content of docs/components/web/game-assets.md
 * @returns the patterns in document order
 * @throws CoverageInputError when the section or its table rows are missing
 */
export function parseNoIconPatterns(markdown: string): NoIconPattern[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.trim() === PATTERN_SECTION_HEADING);
  if (start === -1) {
    throw new CoverageInputError(`game-assets.md has no "${PATTERN_SECTION_HEADING}" section`);
  }
  const patterns: NoIconPattern[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break;
    const row = PATTERN_ROW.exec(line);
    if (!row) continue;
    const source = row[2] as string;
    patterns.push({
      kind: row[1] as NoIconPattern['kind'],
      pattern: new RegExp(source, 'i'),
      source,
    });
  }
  if (patterns.length === 0) {
    throw new CoverageInputError(
      `"${PATTERN_SECTION_HEADING}" in game-assets.md has no pattern rows`,
    );
  }
  return patterns;
}

/**
 * Parses the CSV form of the read-only SELECT (`weapon,total,wounds,deaths`).
 *
 * @param csv - the snapshot, header line first
 * @returns one row per weapon class
 * @throws CoverageInputError on a wrong header, a malformed line or a repeated class
 */
export function parseClassCsv(csv: string): WeaponClassRow[] {
  const [header, ...lines] = csv.split('\n').filter((line) => line.trim() !== '');
  if (header?.trim() !== CSV_HEADER) {
    throw new CoverageInputError(`CSV header must be "${CSV_HEADER}"`);
  }
  const seen = new Set<string>();
  return lines.map((line, index) => {
    const [weapon, total, wounds, deaths, ...rest] = line.trim().split(',');
    const counts = [total, wounds, deaths].map(Number);
    if (
      !weapon ||
      rest.length > 0 ||
      counts.some((count) => !Number.isInteger(count) || count < 0)
    ) {
      throw new CoverageInputError(`CSV line ${index + 2} is malformed: ${line}`);
    }
    if (seen.has(weapon)) throw new CoverageInputError(`CSV repeats the class ${weapon}`);
    seen.add(weapon);
    return {
      weapon,
      total: counts[0] as number,
      wounds: counts[1] as number,
      deaths: counts[2] as number,
    };
  });
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

/**
 * Sorts every class into `resolved` (has an icon), `pawn`, `no-icon`
 * (intentionally without one) or `gap`, and computes the metrics. A class with
 * an icon is always `resolved`, whatever the patterns say.
 *
 * @param rows - the weapon classes with their row counts
 * @param patterns - the documented intentionally-no-icon patterns
 * @param iconFor - the icon lookup; the real `weaponIconSrc` outside tests
 * @param top - how many gap classes to keep in `topGaps`
 * @param familyFor - the family lookup for the glyph fallback; the real `weaponFamily` outside tests
 * @returns the classified classes, totals, metrics and the most frequent gaps
 */
export function buildCoverageReport(
  rows: readonly WeaponClassRow[],
  patterns: readonly NoIconPattern[],
  iconFor: (weapon: string) => string | null,
  top = DEFAULT_TOP,
  familyFor: (weapon: string) => WeaponFamily | null = () => null,
): CoverageReport {
  const classes = rows.map((row): ClassifiedRow => {
    if (iconFor(row.weapon)) return { ...row, kind: 'resolved' };
    const family = familyFor(row.weapon);
    const withFamily = family ? { ...row, family } : row;
    const documented = patterns.find(({ pattern }) => pattern.test(row.weapon));
    if (documented)
      return { ...withFamily, kind: documented.kind, matchedPattern: documented.source };
    return { ...withFamily, kind: 'gap' };
  });

  const totals: CoverageReport['totals'] = {
    resolved: { classes: 0, rows: 0 },
    pawn: { classes: 0, rows: 0 },
    'no-icon': { classes: 0, rows: 0 },
    gap: { classes: 0, rows: 0 },
  };
  const glyph: CoverageReport['glyph'] = { classes: 0, rows: 0, pawnRows: 0, byFamily: {} };
  let resolvedWounds = 0;
  let nonPawnWounds = 0;
  for (const row of classes) {
    totals[row.kind].classes += 1;
    totals[row.kind].rows += row.total;
    if (row.family) {
      glyph.classes += 1;
      glyph.rows += row.total;
      glyph.byFamily[row.family] = (glyph.byFamily[row.family] ?? 0) + row.total;
      if (row.kind === 'pawn') glyph.pawnRows += row.total;
    }
    if (row.kind === 'pawn') continue;
    nonPawnWounds += row.wounds;
    if (row.kind === 'resolved') resolvedWounds += row.wounds;
  }

  const allRows =
    totals.resolved.rows + totals.pawn.rows + totals['no-icon'].rows + totals.gap.rows;
  const nonPawnRows = allRows - totals.pawn.rows;
  const nonPawnClasses = totals.resolved.classes + totals['no-icon'].classes + totals.gap.classes;
  const addressableRows = nonPawnRows - totals['no-icon'].rows;

  return {
    classes,
    totals,
    glyph,
    metrics: {
      m1: ratio(totals.resolved.rows, nonPawnRows),
      m1Wounds: ratio(resolvedWounds, nonPawnWounds),
      m2: ratio(totals.resolved.classes, nonPawnClasses),
      m3: ratio(totals.resolved.rows, allRows),
      m4: ratio(totals.resolved.rows, addressableRows),
      m5: ratio(addressableRows, nonPawnRows),
      m6: ratio(totals.resolved.rows + glyph.rows - glyph.pawnRows, nonPawnRows),
      m7: ratio(totals.resolved.rows + glyph.rows, allRows),
    },
    topGaps: classes
      .filter((row) => row.kind === 'gap')
      .sort((a, b) => b.total - a.total || a.weapon.localeCompare(b.weapon))
      .slice(0, top),
  };
}

function percent(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)} %`;
}

function count(value: number): string {
  return value.toLocaleString('en-US');
}

/**
 * Renders the report as plain text: the metrics with their fractions, the
 * class and row totals per bucket and the top unmatched classes.
 *
 * @param report - the result of {@link buildCoverageReport}
 * @returns the text `main` prints; stable for equal input, so runs can be diffed
 */
export function formatCoverageReport(report: CoverageReport): string {
  const { totals, metrics } = report;
  const nonPawnRows = totals.resolved.rows + totals['no-icon'].rows + totals.gap.rows;
  const nonPawnClasses = totals.resolved.classes + totals['no-icon'].classes + totals.gap.classes;
  const lines = [
    'Weapon icon coverage',
    '',
    `M1  rows, pawn classes excluded      ${percent(metrics.m1)}  (${count(totals.resolved.rows)} / ${count(nonPawnRows)})`,
    `    of which wound rows only          ${percent(metrics.m1Wounds)}`,
    `M2  classes, pawn classes excluded   ${percent(metrics.m2)}  (${count(totals.resolved.classes)} / ${count(nonPawnClasses)})`,
    `M3  rows, pawn classes included      ${percent(metrics.m3)}  (legacy, do not quote)`,
    `M4  M1 without intentional no-icon   ${percent(metrics.m4)}`,
    `M5  ceiling of M1                    ${percent(metrics.m5)}`,
    `M6  icon or family glyph             ${percent(metrics.m6)}  (${count(totals.resolved.rows + report.glyph.rows - report.glyph.pawnRows)} / ${count(nonPawnRows)})`,
    `M7  every row, icon or any glyph     ${percent(metrics.m7)}  (${count(totals.resolved.rows + report.glyph.rows)} / ${count(nonPawnRows + totals.pawn.rows)})`,
    '',
    'Bucket                         classes      rows',
  ];
  const buckets: [string, ClassKind][] = [
    ['resolves to an icon', 'resolved'],
    ['pawn (no icon, excluded)', 'pawn'],
    ['intentionally no icon', 'no-icon'],
    ['gap: no icon yet', 'gap'],
  ];
  for (const [label, kind] of buckets) {
    lines.push(
      `${label.padEnd(28)} ${count(totals[kind].classes).padStart(9)} ${count(totals[kind].rows).padStart(9)}`,
    );
  }
  lines.push(
    `  of which a family glyph    ${count(report.glyph.classes).padStart(9)} ${count(report.glyph.rows).padStart(9)}`,
  );
  for (const [family, rows] of Object.entries(report.glyph.byFamily).sort(
    ([, a], [, b]) => b - a,
  )) {
    lines.push(`    ${family.padEnd(24)}           ${count(rows).padStart(9)}`);
  }
  lines.push(
    '',
    `Top ${report.topGaps.length} classes without an icon (rows, wound rows, death rows, cumulative share of gap rows)`,
  );
  let cumulative = 0;
  for (const row of report.topGaps) {
    cumulative += row.total;
    const share = ratio(cumulative, totals.gap.rows);
    lines.push(
      `${count(row.total).padStart(7)} ${count(row.wounds).padStart(7)} ${count(row.deaths).padStart(6)} ${percent(share).padStart(8)}  ${row.weapon}${row.family ? `  [${row.family}]` : ''}`,
    );
  }
  return lines.join('\n');
}

/** The read-only SELECT behind the report; also the recipe for the CSV snapshot. */
const CLASS_COUNTS_SQL = `
  SELECT weapon,
         count(*)::int AS total,
         (count(*) FILTER (WHERE event_type = 'wound'))::int AS wounds,
         (count(*) FILTER (WHERE event_type = 'death'))::int AS deaths
  FROM combat_events
  WHERE weapon IS NOT NULL
  GROUP BY weapon
  ORDER BY total DESC, weapon`;

async function readRowsFromDatabase(databaseUrl: string): Promise<WeaponClassRow[]> {
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    return await sql.begin('read only', (tx) => tx.unsafe<WeaponClassRow[]>(CLASS_COUNTS_SQL));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

interface CliOptions {
  csvPath?: string;
  top: number;
}

function parseArguments(argv: readonly string[]): CliOptions {
  const options: CliOptions = { top: DEFAULT_TOP };
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--csv' && value) options.csvPath = value;
    else if (flag === '--top' && value && Number.isInteger(Number(value)) && Number(value) >= 0) {
      options.top = Number(value);
    } else {
      throw new CoverageInputError('usage: weapon-icon-coverage [--csv <file>] [--top <n>]');
    }
  }
  return options;
}

/**
 * The image the web app shows for a class (`GameAssetIcon`): its weapon icon, or the symbol of a
 * vehicle that is itself the cause.
 *
 * @param weapon - the engine class of a combat log row
 * @returns the URL of the image, or `null` when the web app shows none
 */
export function gameIconSrc(weapon: string): string | null {
  return weaponIconSrc(weapon) ?? vehicleCauseIconSrc(weapon);
}

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  const patterns = parseNoIconPatterns(readFileSync(DOCUMENT_PATH, 'utf8'));
  let rows: WeaponClassRow[];
  if (options.csvPath) {
    rows = parseClassCsv(readFileSync(options.csvPath, 'utf8'));
  } else {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl)
      throw new CoverageInputError('DATABASE_URL is required (or pass --csv <file>)');
    rows = await readRowsFromDatabase(databaseUrl);
  }
  console.log(
    formatCoverageReport(
      buildCoverageReport(rows, patterns, gameIconSrc, options.top, weaponFamily),
    ),
  );
}

const isEntryPoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((error: unknown) => {
    console.error(
      error instanceof CoverageInputError ? error.message : `fatal: ${(error as Error).message}`,
    );
    process.exit(error instanceof CoverageInputError ? 2 : 1);
  });
}
