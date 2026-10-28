/**
 * weapon-icon-coverage.test.ts — tests for scripts/weapon-icon-coverage.ts.
 *
 * The metric functions are pure, so most cases run on small synthetic rows and
 * on the frozen snapshot `scripts/fixtures/weapon-icon-coverage.csv` (the
 * report's SELECT on the stand data) with the real `gameIconSrc` (weapon icon, then vehicle symbol) and the real
 * pattern table of game-assets.md. The CLI is run as a child process, and the
 * database path against a migrated throwaway database when one is configured.
 *
 * Run: `pnpm exec tsx --test scripts/weapon-icon-coverage.test.ts`
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import postgres from 'postgres';
import { weaponFamily } from '../apps/web/src/lib/weapon-families.ts';
import {
  buildCoverageReport,
  CoverageInputError,
  formatCoverageReport,
  gameIconSrc,
  type NoIconPattern,
  parseClassCsv,
  parseNoIconPatterns,
} from './weapon-icon-coverage.ts';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const SCRIPT = path.join(REPOSITORY_ROOT, 'scripts/weapon-icon-coverage.ts');
const TSX = path.join(REPOSITORY_ROOT, 'node_modules/.bin/tsx');
const FIXTURE = path.join(REPOSITORY_ROOT, 'scripts/fixtures/weapon-icon-coverage.csv');
const DOCUMENT = path.join(REPOSITORY_ROOT, 'docs/components/web/game-assets.md');
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

if (process.env.CI && !DATABASE_URL) {
  throw new Error(
    'CI must provide TEST_DATABASE_URL or DATABASE_URL for weapon-icon-coverage tests',
  );
}

function pattern(kind: NoIconPattern['kind'], source: string): NoIconPattern {
  return { kind, pattern: new RegExp(source, 'i'), source };
}

function runCli(args: string[], env: Record<string, string | undefined> = {}) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.TEST_DATABASE_URL;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete childEnv[key];
  }
  const result = spawnSync(TSX, [SCRIPT, ...args], {
    cwd: REPOSITORY_ROOT,
    env: childEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('parseNoIconPatterns', () => {
  it('reads the table of the real game-assets.md', () => {
    const patterns = parseNoIconPatterns(readFileSync(DOCUMENT, 'utf8'));
    assert.deepEqual(
      patterns.map(({ kind }) => kind),
      ['pawn', ...Array(7).fill('no-icon')],
    );
    assert.ok(patterns[0]?.pattern.test('BP_Soldier_RU_Medic'));
    assert.ok(patterns[0]?.pattern.test('BP_Soldiers_Something'));
    assert.ok(patterns.some(({ pattern: p }) => p.test('BP_Projectile_7_62mm')));
    assert.ok(patterns.some(({ pattern: p }) => p.test('Grenade')));
    assert.ok(patterns.some(({ pattern: p }) => p.test('kraz_6322_destroyed')));
    assert.ok(patterns.some(({ pattern: p }) => p.test('TAPV_obliterate')));
    assert.ok(!patterns.some(({ pattern: p }) => p.test('BP_AK74M')));
    assert.ok(!patterns.some(({ pattern: p }) => p.test('BP_ProjectileLauncher_X')));
  });

  it('stops at the next heading and ignores other tables', () => {
    const markdown = [
      '| pawn | `^IgnoredBefore` | before the section |',
      '## Classes without an icon on purpose',
      '',
      '| Kind | Pattern | Classes |',
      '|---|---|---|',
      '| pawn | `^Pawn` | pawns |',
      '| no-icon | `_wreck$` | wrecks |',
      '| other | `^Other` | not a kind |',
      '## Later section',
      '| no-icon | `^IgnoredAfter` | after the section |',
    ].join('\n');
    assert.deepEqual(
      parseNoIconPatterns(markdown).map(({ kind, source }) => [kind, source]),
      [
        ['pawn', '^Pawn'],
        ['no-icon', '_wreck$'],
      ],
    );
  });

  it('fails loudly when the section or its rows are missing', () => {
    assert.throws(() => parseNoIconPatterns('# Nothing here'), CoverageInputError);
    assert.throws(
      () => parseNoIconPatterns('## Classes without an icon on purpose\n\nno table'),
      CoverageInputError,
    );
  });
});

describe('parseClassCsv', () => {
  it('parses the header and the rows of the SELECT', () => {
    assert.deepEqual(
      parseClassCsv('weapon,total,wounds,deaths\nBP_AK74M,10,8,2\nGrenade,3,3,0\n'),
      [
        { weapon: 'BP_AK74M', total: 10, wounds: 8, deaths: 2 },
        { weapon: 'Grenade', total: 3, wounds: 3, deaths: 0 },
      ],
    );
  });

  it('rejects a wrong header, a malformed line and a repeated class', () => {
    assert.throws(() => parseClassCsv('weapon,count\nBP_AK74M,10'), CoverageInputError);
    assert.throws(
      () => parseClassCsv('weapon,total,wounds,deaths\nBP_AK74M,ten,8,2'),
      CoverageInputError,
    );
    assert.throws(
      () => parseClassCsv('weapon,total,wounds,deaths\nBP_AK74M,10,8'),
      CoverageInputError,
    );
    assert.throws(
      () => parseClassCsv('weapon,total,wounds,deaths\nBP_AK74M,10,8,2,1'),
      CoverageInputError,
    );
    assert.throws(
      () => parseClassCsv('weapon,total,wounds,deaths\nBP_AK74M,10,8,2\nBP_AK74M,1,1,0'),
      CoverageInputError,
    );
  });
});

describe('buildCoverageReport', () => {
  const patterns = [pattern('pawn', '^BP_Soldier'), pattern('no-icon', '^Grenade$')];
  const iconFor = (weapon: string) =>
    weapon.startsWith('Icon') ? `/weapons/${weapon}.webp` : null;
  const rows = [
    { weapon: 'IconA', total: 40, wounds: 30, deaths: 10 },
    { weapon: 'IconGrenade', total: 10, wounds: 10, deaths: 0 },
    { weapon: 'BP_Soldier_X', total: 100, wounds: 5, deaths: 95 },
    { weapon: 'Grenade', total: 20, wounds: 18, deaths: 2 },
    { weapon: 'GapSmall', total: 5, wounds: 5, deaths: 0 },
    { weapon: 'GapBig', total: 25, wounds: 20, deaths: 5 },
  ];

  it('buckets the classes and computes M1 to M5 from the rows', () => {
    const report = buildCoverageReport(rows, patterns, iconFor);
    assert.deepEqual(report.totals, {
      resolved: { classes: 2, rows: 50 },
      pawn: { classes: 1, rows: 100 },
      'no-icon': { classes: 1, rows: 20 },
      gap: { classes: 2, rows: 30 },
    });
    // non-pawn rows: 50 + 20 + 30 = 100
    assert.equal(report.metrics.m1, 0.5);
    assert.equal(report.metrics.m2, 2 / 5);
    assert.equal(report.metrics.m3, 50 / 200);
    assert.equal(report.metrics.m4, 50 / 80);
    assert.equal(report.metrics.m5, 0.8);
    // non-pawn wound rows: 30 + 10 + 18 + 5 + 20 = 83, resolved: 40
    assert.equal(report.metrics.m1Wounds, 40 / 83);
  });

  it('lists only unresolved, non-pawn, non-intentional classes, most frequent first', () => {
    const report = buildCoverageReport(rows, patterns, iconFor);
    assert.deepEqual(
      report.topGaps.map(({ weapon }) => weapon),
      ['GapBig', 'GapSmall'],
    );
    assert.deepEqual(
      buildCoverageReport(rows, patterns, iconFor, 1).topGaps.map(({ weapon }) => weapon),
      ['GapBig'],
    );
  });

  it('never calls a class with an icon intentionally iconless', () => {
    const report = buildCoverageReport(
      [{ weapon: 'Grenade', total: 7, wounds: 7, deaths: 0 }],
      patterns,
      () => '/weapons/grenade.webp',
    );
    assert.equal(report.classes[0]?.kind, 'resolved');
  });

  it('counts the rows of gap classes with a family glyph in M6 and leaves M1 alone', () => {
    const familyFor = (weapon: string) => (weapon === 'GapBig' ? 'rifle' : null);
    const report = buildCoverageReport(rows, patterns, iconFor, 40, familyFor);
    assert.deepEqual(report.glyph, { classes: 1, rows: 25, pawnRows: 0, byFamily: { rifle: 25 } });
    assert.equal(report.metrics.m1, 0.5);
    // resolved 50 + glyph 25 of 100 non-pawn rows
    assert.equal(report.metrics.m6, 0.75);
    assert.equal(report.topGaps[0]?.family, 'rifle');
    assert.equal(report.topGaps[1]?.family, undefined);
    assert.match(
      formatCoverageReport(report),
      /^M6 {2}icon or family glyph +75\.0 % {2}\(75 \/ 100\)$/m,
    );
  });

  it('never gives a glyph to a class with an icon, and counts pawn glyphs in M7 only', () => {
    const report = buildCoverageReport(rows, patterns, iconFor, 40, () => 'bleedout');
    assert.deepEqual(report.glyph, {
      classes: 4,
      rows: 150,
      pawnRows: 100,
      byFamily: { bleedout: 150 },
    });
    // M6: resolved 50 + non-pawn glyph 50 of 100 non-pawn rows; M7: 50 + 150 of all 200 rows.
    assert.equal(report.metrics.m6, 1);
    assert.equal(report.metrics.m7, 1);
    assert.match(
      formatCoverageReport(report),
      /^M7 {2}every row, icon or any glyph +100\.0 % {2}\(200 \/ 200\)$/m,
    );
  });

  it('without a family lookup, M6 equals M1', () => {
    const report = buildCoverageReport(rows, patterns, iconFor);
    assert.deepEqual(report.glyph, { classes: 0, rows: 0, pawnRows: 0, byFamily: {} });
    assert.equal(report.metrics.m6, report.metrics.m1);
    assert.equal(report.metrics.m7, report.metrics.m3);
  });

  it('reports null metrics instead of dividing by zero', () => {
    const report = buildCoverageReport([], patterns, iconFor);
    assert.deepEqual(report.metrics, {
      m1: null,
      m1Wounds: null,
      m2: null,
      m3: null,
      m4: null,
      m5: null,
      m6: null,
      m7: null,
    });
    assert.match(formatCoverageReport(report), /M1 .* n\/a/);
  });
});

describe('the frozen snapshot with the real matcher (issue #174)', () => {
  const patterns = parseNoIconPatterns(readFileSync(DOCUMENT, 'utf8'));
  const report = buildCoverageReport(
    parseClassCsv(readFileSync(FIXTURE, 'utf8')),
    patterns,
    gameIconSrc,
    40,
    weaponFamily,
  );

  it('has the totals of the stand data it was exported from', () => {
    const classes = report.classes.length;
    const rows = report.classes.reduce((sum, row) => sum + row.total, 0);
    assert.equal(classes, 870);
    assert.equal(rows, 33_438);
    assert.deepEqual(report.totals.pawn, { classes: 302, rows: 14_791 });
    assert.deepEqual(report.totals['no-icon'], { classes: 43, rows: 1_317 });
  });

  it('resolves the imported CAF icons and the M4 M68 aliases, and no alias without a second source', () => {
    // 7,457 rows resolved before #174; the 19 CAF and Browning classes add 1,374 and the two M4 M68 aliases 269.
    // 35 aliases without a second source (34 on the shared designation and AK74_45rnd; all 35 occur in the
    // snapshot, 1,105 rows) were removed (acceptance criterion 5), which leaves 7,995 rows. The review of #174
    // then removed the four rounds that launchers with different icons share (M72A7_Rocket_Proj2 with the
    // HAR-66, the three RPG7 rounds; 14 + 152 + 34 + 32 = 232 rows), which leaves 7,763 rows. The 26 game HUD
    // textures imported for option C (#241) serve 28 classes (the aliases of "Alias evidence" and the classes
    // named like their file) and add 2,012 rows: 9,775. The game client (build 26005399, #174) names the HUD
    // texture of every weapon blueprint: 1,204 aliases, 387 resolving classes and 15,767 rows. On 2026-10-27
    // the texture the game draws for a class that sets none (`client-default`), the rounds of one weapon
    // (`round`), placed objects and the 30 mm tracer variants, and the map symbol of a vehicle that is the
    // cause added 70 classes and 1,314 rows, and the vehicle weapons the client export skipped (no `BP_` prefix; the
    // dedicated server build names their texture) 14 more and 126 rows: 471 classes and 17,207 rows.
    assert.deepEqual(report.totals.resolved, { classes: 471, rows: 17_207 });
    assert.equal(report.metrics.m1, 17_207 / 18_647);
  });

  // Ratchet: these floors are today's values. A change that lowers one (a removed
  // icon or alias, a family rule that no longer matches) fails here; raise the
  // floor in the same change that improves coverage.
  it('does not let coverage drop below the recorded floors', () => {
    assert.ok((report.metrics.m1 as number) >= 17_207 / 18_647, 'M1 dropped');
    assert.ok((report.metrics.m2 as number) >= 471 / 568, 'M2 dropped');
    assert.ok((report.metrics.m6 as number) >= 1, 'M6 dropped');
    assert.ok(
      (report.metrics.m7 as number) >= 1,
      'M7 dropped: a row of the snapshot shows nothing',
    );
  });

  it('gives every unresolved class of the snapshot a family or cause glyph', () => {
    assert.deepEqual(report.glyph, {
      classes: 399,
      rows: 16_231,
      pawnRows: 14_791,
      byFamily: {
        bleedout: 14_791,
        bullet: 1_049,
        wreck: 136,
        grenade: 119,
        artillery: 107,
        'machine-gun': 12,
        sniper: 8,
        launcher: 5,
        fire: 4,
      },
    });
    const blank = report.classes.filter((row) => row.kind !== 'resolved' && !row.family);
    assert.deepEqual(
      blank.map((row) => row.weapon),
      [],
    );
  });

  it('resolves the classes the game draws a default or one weapon for', () => {
    const resolved = new Set(
      report.classes.filter((row) => row.kind === 'resolved').map((row) => row.weapon),
    );
    for (const weapon of [
      'BP_RPG7_Frag_Proj2',
      'BP_35MM_Proj_QLZ87_HEDP',
      'BP_C13Frag',
      'BP_MI8_AFU',
    ]) {
      assert.ok(resolved.has(weapon), `${weapon} must resolve`);
    }
  });

  it('prints a stable report', () => {
    const text = formatCoverageReport(report);
    assert.match(text, /^M1 {2}rows, pawn classes excluded {6}92\.3 % {2}\(17,207 \/ 18,647\)$/m);
    assert.match(text, /^M5 {2}ceiling of M1 +92\.9 %$/m);
    assert.match(text, /^M6 {2}icon or family glyph +100\.0 % {2}\(18,647 \/ 18,647\)$/m);
    assert.match(text, /^M7 {2}every row, icon or any glyph +100\.0 % {2}\(33,438 \/ 33,438\)$/m);
    assert.match(text, /^ {5}27 {6}26 {6}1 {3}22\.0 % {2}BP_Heavy_Mortarround4 {2}\[artillery\]$/m);
  });
});

describe('weapon-icon-coverage CLI', () => {
  it('prints the report for a CSV snapshot without a database', () => {
    const result = runCli(['--csv', FIXTURE, '--top', '2'], { DATABASE_URL: undefined });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Weapon icon coverage\n/);
    assert.match(result.stdout, /\(17,207 \/ 18,647\)/);
    assert.match(result.stdout, /Top 2 classes without an icon/);
    assert.equal(result.stderr, '');
  });

  it('uses exit 2 for missing configuration and bad arguments', () => {
    const missing = runCli([], { DATABASE_URL: undefined });
    assert.equal(missing.status, 2);
    assert.equal(missing.stdout, '');
    assert.equal(missing.stderr, 'DATABASE_URL is required (or pass --csv <file>)\n');

    const badFlag = runCli(['--nope', '1'], { DATABASE_URL: undefined });
    assert.equal(badFlag.status, 2);
    assert.match(badFlag.stderr, /usage: weapon-icon-coverage/);

    const badTop = runCli(['--csv', FIXTURE, '--top', 'many'], { DATABASE_URL: undefined });
    assert.equal(badTop.status, 2);
  });

  it('exits 1 with a message when the database is unreachable', () => {
    const result = runCli([], { DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^fatal: /);
  });
});

describe('weapon-icon-coverage CLI with a migrated database', { skip: !DATABASE_URL }, () => {
  const database = `weapon_icon_coverage_test_${process.pid}_${Date.now()}`;
  let administrator: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;

  function databaseUrl(name: string): string {
    const url = new URL(DATABASE_URL as string);
    url.pathname = `/${name}`;
    url.searchParams.delete('options');
    return url.toString();
  }

  before(async () => {
    administrator = postgres(databaseUrl('postgres'), {
      max: 1,
      prepare: false,
      onnotice: () => undefined,
    });
    await administrator.unsafe(`CREATE DATABASE "${database}"`);
    const migration = spawnSync('pnpm', ['--filter', '@squad/db', 'migrate'], {
      cwd: REPOSITORY_ROOT,
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl(database),
        TEST_DATABASE_URL: databaseUrl(database),
      },
      encoding: 'utf8',
      timeout: 120_000,
    });
    assert.equal(
      migration.status,
      0,
      `database migration failed\n${migration.stdout}\n${migration.stderr}`,
    );
    sql = postgres(databaseUrl(database), { max: 1, prepare: false });
  });

  after(async () => {
    await sql?.end({ timeout: 5 });
    await administrator?.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await administrator?.end({ timeout: 5 });
  });

  it('counts the weapon classes of combat_events with the real schema and ignores null weapons', async () => {
    const serverId = '00000000-0000-4000-8000-000000000174';
    await sql`INSERT INTO servers (id, display_name, slug) VALUES (${serverId}, 'coverage', 'coverage')`;
    const events: [string, string | null][] = [
      ['wound', 'BP_AK74M'],
      ['wound', 'BP_AK74M'],
      ['death', 'BP_AK74M'],
      ['wound', 'BP_RPG7_Frag_Proj2'],
      ['death', 'BP_Soldier_RU_Medic'],
      ['revive', null],
    ];
    for (const [eventType, weapon] of events) {
      await sql`
        INSERT INTO combat_events (event_type, server_id, weapon, occurred_at)
        VALUES (${eventType}, ${serverId}, ${weapon}, ${new Date('2026-09-10T10:00:00.000Z')})
      `;
    }

    const result = runCli(['--top', '5'], { DATABASE_URL: databaseUrl(database) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\(3 \/ 4\)/);
    assert.match(
      result.stdout,
      /^ {6}1 {7}1 {6}0 {2}100\.0 % {2}BP_RPG7_Frag_Proj2 {2}\[launcher\]$/m,
    );
    assert.doesNotMatch(result.stdout, /BP_AK74M|Soldier/);
  });
});
