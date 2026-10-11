import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { mediaFiles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './integration/harness.js';

/** Multipart part limit of this file's app; the production value is 2 GiB. */
const TEST_UPLOAD_LIMIT_BYTES = 4096;

// The harness registers @fastify/multipart with this constant, so lowering it
// makes the real parser cut an over-limit part exactly as it does at 2 GiB.
vi.mock('../src/lib/media-storage.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/media-storage.js')>()),
  MEDIA_MAX_UPLOAD_BYTES: 4096,
}));

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let h: IntegrationHarness;

function pngUpload(totalBytes: number) {
  const boundary = `----tooLarge${randomUUID().replace(/-/g, '')}`;
  const content = Buffer.concat([
    PNG_SIGNATURE,
    Buffer.alloc(totalBytes - PNG_SIGNATURE.length, 3),
  ]);
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

function storedFiles(): string[] {
  return readdirSync(h.mediaDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
}

describeIfDbAndRedis('POST /api/v1/media size limit', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(830100) } });
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('answers 413 file_too_large for a part the parser cut at the limit and keeps nothing', async () => {
    const { body, contentType } = pngUpload(TEST_UPLOAD_LIMIT_BYTES + 1);

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/media',
      headers: { cookie: await loginAsOwner(h), 'content-type': contentType },
      payload: body,
    });

    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: 'file_too_large' });
    expect(storedFiles()).toEqual([]);
    const rows = await h.db
      .select({ id: mediaFiles.id })
      .from(mediaFiles)
      .where(eq(mediaFiles.originalFilename, 'big.png'));
    expect(rows).toEqual([]);
  });

  it('still accepts a part exactly at the limit', async () => {
    const { body, contentType } = pngUpload(TEST_UPLOAD_LIMIT_BYTES);

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/media',
      headers: { cookie: await loginAsOwner(h), 'content-type': contentType },
      payload: body,
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().size_bytes).toBe(TEST_UPLOAD_LIMIT_BYTES);
  });
});
