import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { storeMediaUpload } from '../../src/lib/media-storage.js';

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const NOW = new Date('2026-07-15T00:00:00Z');

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

describe('storeMediaUpload stream failure handling (#37)', () => {
  let baseDir: string;

  beforeEach(async () => {
    baseDir = await mkdtemp(path.join(tmpdir(), 'media-storage-'));
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it('removes the partial file and rejects when the source aborts mid-upload', async () => {
    const aborted = new Error('premature close');
    async function* abortingSource(): AsyncGenerator<Buffer> {
      yield PNG_HEADER;
      yield Buffer.alloc(64 * 1024, 1);
      throw aborted;
    }

    await expect(
      storeMediaUpload({
        baseDir,
        id: 'aborted',
        mimeType: 'image/png',
        source: abortingSource(),
        now: NOW,
      }),
    ).rejects.toBe(aborted);

    expect(await listFiles(baseDir)).toEqual([]);
  });

  it('rejects instead of crashing when the destination cannot be written', async () => {
    // A directory already sitting at the target path makes open() fail with
    // EISDIR, the same unhandled WriteStream 'error' path as ENOSPC/EACCES.
    await mkdir(path.join(baseDir, '2026', '07', 'blocked.png'), { recursive: true });
    async function* source(): AsyncGenerator<Buffer> {
      yield PNG_HEADER;
      yield Buffer.alloc(1024, 1);
    }

    await expect(
      storeMediaUpload({
        baseDir,
        id: 'blocked',
        mimeType: 'image/png',
        source: source(),
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'EISDIR' });

    expect((await stat(path.join(baseDir, '2026', '07', 'blocked.png'))).isDirectory()).toBe(true);
  });

  it('still stores a well-formed upload', async () => {
    async function* source(): AsyncGenerator<Buffer> {
      yield PNG_HEADER;
      yield Buffer.alloc(1024, 1);
    }

    const stored = await storeMediaUpload({
      baseDir,
      id: 'ok',
      mimeType: 'image/png',
      source: source(),
      now: NOW,
    });

    expect(stored.relativePath).toBe('2026/07/ok.png');
    expect(stored.sizeBytes).toBe(PNG_HEADER.length + 1024);
    expect(await listFiles(baseDir)).toEqual(['ok.png']);
  });
});

describe('storeMediaUpload directory permissions (#157)', () => {
  let baseDir: string;
  let previousUmask: number;

  beforeEach(async () => {
    baseDir = await mkdtemp(path.join(tmpdir(), 'media-storage-'));
    // The api container's umask; it strips group write from mkdir's mode.
    previousUmask = process.umask(0o022);
  });

  afterEach(async () => {
    process.umask(previousUmask);
    await rm(baseDir, { recursive: true, force: true });
  });

  async function store(id: string, now: Date) {
    async function* source(): AsyncGenerator<Buffer> {
      yield PNG_HEADER;
    }
    return storeMediaUpload({ baseDir, id, mimeType: 'image/png', source: source(), now });
  }

  const modeOf = async (...segments: string[]) =>
    (await stat(path.join(baseDir, ...segments))).mode & 0o7777;

  it('creates the year and month directories group-writable so worker-media-publisher can delete published files', async () => {
    await store('first', NOW);

    expect(await modeOf('2026')).toBe(0o775);
    expect(await modeOf('2026', '07')).toBe(0o775);
  });

  it('leaves the mode of an existing directory alone', async () => {
    await mkdir(path.join(baseDir, '2026'), { mode: 0o750 });
    await store('existing-year', NOW);

    expect(await modeOf('2026')).toBe(0o750);
    expect(await modeOf('2026', '07')).toBe(0o775);
  });

  it('creates a new month next to an existing one', async () => {
    await store('july', NOW);
    await store('august', new Date('2026-08-01T00:00:00Z'));

    expect(await modeOf('2026', '08')).toBe(0o775);
    expect(await listFiles(baseDir)).toEqual(expect.arrayContaining(['july.png', 'august.png']));
  });
});
