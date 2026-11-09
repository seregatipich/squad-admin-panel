import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// migrate.ts runs on import, so each case reloads it with the environment of one deploy and stops
// it before it can reach a database.

const directory = mkdtempSync(path.join(tmpdir(), 'squad-migrate-env-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const runMigrate = async (): Promise<void> => {
  vi.resetModules();
  await import('../src/migrate.js');
};

describe('migrate DATABASE_URL', () => {
  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', undefined);
    vi.stubEnv('DATABASE_URL_FILE', undefined);
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('exits with an error when neither DATABASE_URL nor DATABASE_URL_FILE is set', async () => {
    await expect(runMigrate()).rejects.toThrow('process.exit');
    expect(console.error).toHaveBeenCalledWith('DATABASE_URL is required');
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it('reads the URL from DATABASE_URL_FILE and goes on to validate the application role', async () => {
    const urlFile = path.join(directory, 'database-url');
    writeFileSync(urlFile, 'postgres://u:p@127.0.0.1:1/db\n');
    vi.stubEnv('DATABASE_URL_FILE', urlFile);
    vi.stubEnv('PANEL_DB_USER', 'Not-A-Role');
    vi.stubEnv('PANEL_DB_PASSWORD', 'a'.repeat(16));
    await expect(runMigrate()).rejects.toThrow('PANEL_DB_USER must be a lowercase SQL identifier');
    expect(process.exit).not.toHaveBeenCalled();
  });
});
