import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveSidecarRedisUrl } from '../src/lib/sidecar-config.js';

describe('resolveSidecarRedisUrl', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'sidecar-config-'));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it('uses SIDECAR_REDIS_URL, or the loopback default when it is unset', () => {
    expect(resolveSidecarRedisUrl({ SIDECAR_REDIS_URL: 'redis://sidecar:6379' })).toBe(
      'redis://sidecar:6379',
    );
    expect(resolveSidecarRedisUrl({})).toBe('redis://127.0.0.1:6379');
  });

  it('reads the URL from the file SIDECAR_REDIS_URL_FILE names', () => {
    const file = path.join(directory, 'sidecar_redis_url');
    writeFileSync(file, 'redis://rnsquadjs:secret@127.0.0.1:6379\n');
    expect(resolveSidecarRedisUrl({ SIDECAR_REDIS_URL_FILE: file })).toBe(
      'redis://rnsquadjs:secret@127.0.0.1:6379',
    );
  });
});
