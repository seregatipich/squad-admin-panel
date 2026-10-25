/**
 * weapon-icon-provenance.test.ts — the committed icons are the files the provenance tables describe.
 *
 * The "Provenance and licence" section of docs/components/web/game-assets.md lists, for the
 * 14 black-only upstream icons and the game HUD textures of option C that are still in the
 * repository, the sha256 of the committed `.webp`. The "Provenance of the client icons"
 * section of docs/components/web/game-assets-client-evidence.md lists every file imported from
 * the game client (issue #174, build 26005399) with the sha256 of the source texture and of the
 * committed file. Without a check, replacing a file leaves the tables claiming a source the bytes
 * no longer have. This test hashes every listed file under `apps/web/public` and compares.
 *
 * The other direction matters as much: every image of `weapons`, `vehicles` and `kits` must have a
 * row in one of those tables or be named in the "Archive files without a row" table of
 * game-assets.md, so an image added without its provenance fails here.
 *
 * Run: `pnpm exec tsx --test scripts/weapon-icon-provenance.test.ts`
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const PUBLIC_DIRECTORY = path.join(REPOSITORY_ROOT, 'apps/web/public');
const DOCUMENTS = path.join(REPOSITORY_ROOT, 'docs/components/web');

/** A provenance table: where it lives, the section that holds it, its header and how a first cell names the file. */
interface ProvenanceTable {
  document: string;
  section: string;
  header: string;
  /** Folder of `apps/web/public` that the first cell's slug lives in; `null` when the cell is already `folder/file.ext`. */
  folder: 'weapons' | null;
}

const TABLES: ProvenanceTable[] = [
  {
    document: path.join(DOCUMENTS, 'game-assets.md'),
    section: '## Provenance and licence',
    header: '| Slug | Game texture',
    folder: 'weapons',
  },
  {
    document: path.join(DOCUMENTS, 'game-assets.md'),
    section: '## Provenance and licence',
    header: '| Slug | Upstream path',
    folder: 'weapons',
  },
  {
    document: path.join(DOCUMENTS, 'game-assets-client-evidence.md'),
    section: '## Provenance of the client icons',
    header: '| File | Client source',
    folder: null,
  },
];

interface ProvenanceRow {
  /** Path of the file relative to `apps/web/public`. */
  file: string;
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

/** The body of the section titled `title` of the document. */
function sectionBody(document: string, title: string): string[] {
  const lines = document.split('\n');
  const start = lines.indexOf(title);
  assert.notEqual(start, -1, `no "${title}" section`);
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith('## '));
  return lines.slice(start + 1, length === -1 ? undefined : start + 1 + length);
}

/** File and sha256 of every row of the table described by `table`; the file is the first code span, the sha256 the last cell. */
function provenanceRows(table: ProvenanceTable): ProvenanceRow[] {
  const section = sectionBody(readFileSync(table.document, 'utf8'), table.section);
  const start = section.findIndex((line) => line.startsWith(table.header));
  assert.notEqual(start, -1, `no table headed "${table.header}"`);
  const rows: ProvenanceRow[] = [];
  for (const line of section.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    const cells = tableCells(line);
    const name = /^`([^`]+)`$/.exec(cells[0] ?? '')?.[1];
    const sha256 = /^`([0-9a-f]{64})`$/.exec(cells[cells.length - 1] ?? '')?.[1];
    assert.ok(name && sha256, `unreadable provenance row: ${line.slice(0, 80)}`);
    rows.push({ file: table.folder ? `${table.folder}/${name}.webp` : name, sha256 });
  }
  return rows;
}

/** Lines describing every listed file of `directory` that is missing or whose sha256 differs from its row. */
function mismatchedFiles(rows: ProvenanceRow[], directory: string): string[] {
  return rows.flatMap(({ file, sha256 }) => {
    const absolute = path.join(directory, file);
    if (!existsSync(absolute)) return [`${file} is missing`];
    const actual = createHash('sha256').update(readFileSync(absolute)).digest('hex');
    return actual === sha256 ? [] : [`${file}: table says ${sha256}, file is ${actual}`];
  });
}

/** The folders of `apps/web/public` whose every image needs a provenance row. */
const IMAGE_FOLDERS = ['weapons', 'vehicles', 'kits'];

/**
 * Files named by the "Archive files without a row" table of game-assets.md: one row per folder,
 * the first cell `folder/*.ext`, the last cell the slugs as code spans.
 */
function archiveFiles(): string[] {
  const section = sectionBody(
    readFileSync(path.join(DOCUMENTS, 'game-assets.md'), 'utf8'),
    '## Provenance and licence',
  );
  const header = '| Files of `apps/web/public`';
  const start = section.findIndex((line) => line.startsWith(header));
  assert.notEqual(start, -1, `no table headed "${header}"`);
  const files: string[] = [];
  for (const line of section.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    const cells = tableCells(line);
    const target = /^`([a-z]+)\/\*\.([a-z]+)`$/.exec(cells[0] ?? '');
    assert.ok(target, `unreadable archive row: ${line.slice(0, 80)}`);
    const slugs = [...(cells[cells.length - 1] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    for (const slug of slugs) files.push(`${target[1]}/${slug}.${target[2]}`);
  }
  return files;
}

/** Every image file of the three folders under `directory`, as `folder/name.ext`. */
function imageFiles(directory: string): string[] {
  return IMAGE_FOLDERS.flatMap((folder) =>
    readdirSync(path.join(directory, folder)).map((name) => `${folder}/${name}`),
  );
}

/** The files of `directory` that no row of `listed` names. */
function unlistedFiles(listed: Set<string>, directory: string): string[] {
  return imageFiles(directory)
    .filter((file) => !listed.has(file))
    .sort();
}

describe('icon provenance (issue #174)', () => {
  const tables = TABLES.map(provenanceRows);
  const rows = tables.flat();

  it('reads every provenance table', () => {
    for (const [index, table] of tables.entries()) {
      assert.ok(table.length > 0, `the table headed "${TABLES[index]?.header}" has no rows`);
    }
  });

  it('lists no file twice', () => {
    const files = rows.map((row) => row.file);
    const repeated = files.filter((file, index) => files.indexOf(file) !== index);
    assert.deepEqual(repeated, []);
  });

  it('matches the sha256 of every listed file to the committed file', () => {
    assert.deepEqual(mismatchedFiles(rows, PUBLIC_DIRECTORY), []);
  });

  it('names every image of weapons, vehicles and kits in a provenance table or the archive table', () => {
    const listed = new Set([...rows.map((row) => row.file), ...archiveFiles()]);
    assert.deepEqual(unlistedFiles(listed, PUBLIC_DIRECTORY), []);
  });

  it('keeps the archive table to files that exist and have no other row', () => {
    const archive = archiveFiles();
    const rowFiles = new Set(rows.map((row) => row.file));
    const onDisk = new Set(imageFiles(PUBLIC_DIRECTORY));
    assert.deepEqual(
      archive.filter((file, index) => archive.indexOf(file) !== index),
      [],
      'archive table lists a file twice',
    );
    assert.deepEqual(
      archive.filter((file) => !onDisk.has(file)),
      [],
      'archive table lists a missing file',
    );
    assert.deepEqual(
      archive.filter((file) => rowFiles.has(file)),
      [],
      'archive table repeats a file that has a provenance row',
    );
  });

  it('documents the file count of every folder', () => {
    const document = readFileSync(path.join(DOCUMENTS, 'game-assets.md'), 'utf8');
    for (const folder of [...IMAGE_FOLDERS, 'maps']) {
      const documented = new RegExp(`^\\| \`public/${folder}\` \\| (\\d+) \\|`, 'm').exec(
        document,
      )?.[1];
      assert.equal(
        Number(documented),
        readdirSync(path.join(PUBLIC_DIRECTORY, folder)).length,
        `game-assets.md counts ${documented} files in public/${folder}`,
      );
    }
  });

  it('lists the client files of every folder it imported into', () => {
    const folders = new Set((tables[2] ?? []).map((row) => row.file.split('/')[0]));
    assert.deepEqual([...folders].sort(), ['kits', 'vehicles', 'weapons']);
  });

  it('notices an image that no table lists', () => {
    const scratch = mkdtempSync(path.join(tmpdir(), 'icon-unlisted-'));
    try {
      for (const file of imageFiles(PUBLIC_DIRECTORY)) {
        mkdirSync(path.dirname(path.join(scratch, file)), { recursive: true });
        copyFileSync(path.join(PUBLIC_DIRECTORY, file), path.join(scratch, file));
      }
      const listed = new Set([...rows.map((row) => row.file), ...archiveFiles()]);
      assert.deepEqual(unlistedFiles(listed, scratch), []);
      writeFileSync(path.join(scratch, 'weapons/unlisted_icon.webp'), Buffer.from('no row'));
      assert.deepEqual(unlistedFiles(listed, scratch), ['weapons/unlisted_icon.webp']);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('notices a listed file replaced with other bytes', () => {
    const scratch = mkdtempSync(path.join(tmpdir(), 'icon-provenance-'));
    try {
      for (const { file } of rows) {
        mkdirSync(path.dirname(path.join(scratch, file)), { recursive: true });
        copyFileSync(path.join(PUBLIC_DIRECTORY, file), path.join(scratch, file));
      }
      assert.deepEqual(mismatchedFiles(rows, scratch), []);
      writeFileSync(path.join(scratch, 'weapons/mg3.webp'), Buffer.from('not the game texture'));
      const mismatches = mismatchedFiles(rows, scratch);
      assert.equal(mismatches.length, 1);
      assert.match(mismatches[0] ?? '', /^weapons\/mg3\.webp: table says /);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
