import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MediaUploadMimeType } from '@squad/shared-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MediaMagicByteMismatchError, storeMediaUpload } from '../src/lib/media-storage.js';

/**
 * Magic-byte allowlist of `storeMediaUpload`: each accepted upload type is
 * recognised by its own signature, a lying `Content-Type` is refused, and no
 * rejected upload leaves a file behind. PNG and MP4 are covered by
 * `media.test.ts`; this file covers JPEG, WebM and the fall-through arm.
 */

const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const WEBM_HEADER = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81,
]);
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

let baseDir: string;

beforeEach(async () => {
  baseDir = await mkdtemp(path.join(tmpdir(), 'media-magic-'));
});

afterEach(async () => {
  await rm(baseDir, { recursive: true, force: true });
});

async function* bytes(...chunks: Buffer[]): AsyncGenerator<Buffer> {
  for (const chunk of chunks) yield chunk;
}

async function store(mimeType: MediaUploadMimeType | string, ...chunks: Buffer[]) {
  return storeMediaUpload({
    baseDir,
    id: 'upload',
    mimeType: mimeType as MediaUploadMimeType,
    source: bytes(...chunks),
  });
}

async function filesOnDisk(): Promise<string[]> {
  const entries = await readdir(baseDir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

describe('storeMediaUpload magic bytes', () => {
  it('stores a JPEG whose bytes start with the FF D8 FF signature', async () => {
    const stored = await store('image/jpeg', JPEG_HEADER, Buffer.alloc(64, 7));

    expect(stored.relativePath).toMatch(/\/upload\.jpg$/);
    expect(await filesOnDisk()).toEqual(['upload.jpg']);
  });

  it('refuses a PNG declared as image/jpeg and removes the partial file', async () => {
    await expect(store('image/jpeg', PNG_HEADER, Buffer.alloc(16))).rejects.toBeInstanceOf(
      MediaMagicByteMismatchError,
    );

    expect(await filesOnDisk()).toEqual([]);
  });

  it('refuses a JPEG whose signature is cut one byte short', async () => {
    await expect(store('image/jpeg', Buffer.from([0xff, 0xd8]))).rejects.toBeInstanceOf(
      MediaMagicByteMismatchError,
    );
  });

  it('stores a WebM whose bytes start with the EBML 1A 45 DF A3 signature', async () => {
    const stored = await store('video/webm', WEBM_HEADER, Buffer.alloc(64, 9));

    expect(stored.relativePath).toMatch(/\/upload\.webm$/);
    expect(await filesOnDisk()).toEqual(['upload.webm']);
  });

  it('refuses a JPEG declared as video/webm', async () => {
    await expect(store('video/webm', JPEG_HEADER, Buffer.alloc(16))).rejects.toBeInstanceOf(
      MediaMagicByteMismatchError,
    );

    expect(await filesOnDisk()).toEqual([]);
  });

  it('refuses a WebM signature that differs in its last byte', async () => {
    const nearMiss = Buffer.from(WEBM_HEADER);
    nearMiss[3] = 0xa4;

    await expect(store('video/webm', nearMiss)).rejects.toBeInstanceOf(MediaMagicByteMismatchError);
  });

  it('refuses a mime type outside the allowlist even when the bytes are a valid PNG', async () => {
    await expect(store('image/gif', PNG_HEADER, Buffer.alloc(16))).rejects.toBeInstanceOf(
      MediaMagicByteMismatchError,
    );
  });

  it('recognises a signature split across chunks', async () => {
    const stored = await store('image/jpeg', JPEG_HEADER.subarray(0, 2), JPEG_HEADER.subarray(2));

    expect(stored.sizeBytes).toBe(JPEG_HEADER.length);
  });
});
