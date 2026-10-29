import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { runRepairWithDump } from '../src/combat/bleed-out-weapon-backfill-cli.js';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  type IsolatedPackageTestDatabase,
} from './helpers/isolated-database.js';

const HEADER = 'id,old\n';

describeIfDb('runRepairWithDump', () => {
  let database: IsolatedPackageTestDatabase;
  let dir: string;

  beforeAll(async () => {
    database = await createIsolatedPackageTestDatabase(
      process.env.DATABASE_URL as string,
      'repair_with_dump',
    );
  });

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'repair-with-dump-'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the header, then every line the repair dumps, and prints the report', async () => {
    const dumpPath = join(dir, 'rollback.csv');

    await runRepairWithDump(database.url, dumpPath, HEADER, async (sql, dump) => {
      await dump.writeDump?.(['1,a', '2,b']);
      const [row] = await sql<{ one: number }[]>`SELECT 1 AS one`;
      return { one: row?.one };
    });

    expect(readFileSync(dumpPath, 'utf8')).toBe('id,old\n1,a\n2,b\n');
    expect(statSync(dumpPath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0]))).toEqual({ one: 1 });
  });

  it('hands a run without a rollback file no writeDump and creates no file', async () => {
    let seen: unknown = 'unset';

    await runRepairWithDump(database.url, undefined, HEADER, async (_sql, dump) => {
      seen = dump.writeDump;
      return {};
    });

    expect(seen).toBeUndefined();
  });

  it('stops with a message when the rollback file already exists', async () => {
    const dumpPath = join(dir, 'rollback.csv');
    await runRepairWithDump(database.url, dumpPath, HEADER, async () => ({}));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    const repair = vi.fn(async () => ({}));

    await expect(runRepairWithDump(database.url, dumpPath, HEADER, repair)).rejects.toThrow(
      'exit 1',
    );

    expect(error).toHaveBeenCalledWith(expect.stringContaining('already exists'));
    expect(repair).not.toHaveBeenCalled();
    expect(readFileSync(dumpPath, 'utf8')).toBe(HEADER);
  });

  it('rethrows a rollback file error other than an existing file', async () => {
    const repair = vi.fn(async () => ({}));

    await expect(
      runRepairWithDump(database.url, join(dir, 'missing', 'rollback.csv'), HEADER, repair),
    ).rejects.toMatchObject({ code: 'ENOENT' });

    expect(repair).not.toHaveBeenCalled();
  });
});
