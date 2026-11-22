import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// main() runs only when the module is the process entry point, so the child-process test in
// required-env.test.ts cannot be measured for coverage. This one makes the module believe it is
// the entry point and stops it at its first fatal exit.

const { logger } = vi.hoisted(() => ({
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));
vi.mock('pino', () => ({ default: vi.fn(() => logger) }));

const entry = path.resolve(import.meta.dirname, '../../src/diag-flush/index.ts');
const directory = mkdtempSync(path.join(tmpdir(), 'squad-diag-flush-env-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const originalArgv1 = process.argv[1];
const exit = vi.spyOn(process, 'exit');

/** Makes the next `process.exit` end main() the way the real one ends the process. */
function endMainAtNextExit(): void {
  exit.mockImplementationOnce(() => {
    throw new Error('process.exit');
  });
}

/** Starts the module as the entry point and waits for its startup to end in `process.exit`. */
async function startAsEntryPoint(): Promise<void> {
  process.argv[1] = entry;
  vi.resetModules();
  await import('../../src/diag-flush/index.js');
  await vi.waitFor(() => expect(exit).toHaveBeenCalled());
}

describe('diag-flush startup environment', () => {
  beforeEach(() => {
    for (const name of ['DATABASE_URL', 'REDIS_URL']) {
      vi.stubEnv(name, undefined);
      vi.stubEnv(`${name}_FILE`, undefined);
    }
    exit.mockReset();
    exit.mockImplementation(() => undefined as never);
    logger.fatal.mockClear();
  });

  afterEach(() => {
    process.argv[1] = originalArgv1 as string;
    vi.unstubAllEnvs();
  });

  it('exits with a fatal log when neither DATABASE_URL nor DATABASE_URL_FILE is set', async () => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
    endMainAtNextExit();
    await startAsEntryPoint();
    expect(logger.fatal).toHaveBeenNthCalledWith(1, 'DATABASE_URL is required');
    expect(exit).toHaveBeenNthCalledWith(1, 1);
  });

  it('reads DATABASE_URL from its file and then requires REDIS_URL', async () => {
    const urlFile = path.join(directory, 'database-url');
    writeFileSync(urlFile, 'postgres://u:p@127.0.0.1:1/db\n');
    vi.stubEnv('DATABASE_URL_FILE', urlFile);
    endMainAtNextExit();
    await startAsEntryPoint();
    expect(logger.fatal).toHaveBeenNthCalledWith(1, 'REDIS_URL is required');
    expect(exit).toHaveBeenNthCalledWith(1, 1);
  });

  it('reports a DATABASE_URL_FILE that cannot be read as the fatal error', async () => {
    const missing = path.join(directory, 'missing');
    vi.stubEnv('DATABASE_URL_FILE', missing);
    await startAsEntryPoint();
    expect(logger.fatal).toHaveBeenCalledWith(
      { err: `DATABASE_URL_FILE=${missing} is not a readable file` },
      'fatal',
    );
    expect(exit).toHaveBeenCalledWith(1);
  });
});
