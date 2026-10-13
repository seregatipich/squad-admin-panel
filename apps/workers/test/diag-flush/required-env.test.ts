import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The worker must refuse to start without its connection strings rather than
// quietly talking to a Redis on its own loopback (the container's, which does
// not exist), so a missing variable shows up as a failed start.

// The built entry, like contract.test.ts: workspace packages resolve to their dist.
const entry = path.resolve(import.meta.dirname, '../../dist/diag-flush/index.js');

function startWorker(env: Record<string, string>) {
  return spawnSync(process.execPath, [entry], {
    // PATH only, so the caller's own DATABASE_URL / REDIS_URL cannot leak in.
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
}

describe('diag-flush required environment', () => {
  it('exits with a clear message when REDIS_URL is unset instead of defaulting to localhost', () => {
    const result = startWorker({ DATABASE_URL: 'postgres://u:p@127.0.0.1:1/db' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('REDIS_URL is required');
  });

  it('exits with a clear message when DATABASE_URL is unset', () => {
    const result = startWorker({ REDIS_URL: 'redis://127.0.0.1:1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('DATABASE_URL is required');
  });
});
