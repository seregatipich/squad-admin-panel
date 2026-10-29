/**
 * Regression for postgres.js `begin()` whose backend was terminated while its scope awaited other
 * work (patched in `patches/postgres@3.4.9.patch`, the `begin()` shape of porsager/postgres#1199):
 * the scope kept the connection the pool had moved to `closed`, so once the pool reconnected that
 * slot for another client, the scope's later statements and its final `commit` or `rollback` ran
 * on that client's session and ended that client's transaction. The patched driver rejects every
 * later statement of a dead scope with `CONNECTION_CLOSED` and never touches the connection again.
 */
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL ?? '';
const PROBE_TABLE = `begin_closed_probe_${process.pid}`;

let observer: ReturnType<typeof postgres>;
let sql: ReturnType<typeof postgres>;

async function backendPid(client: postgres.Sql | postgres.TransactionSql): Promise<number> {
  const [row] = await client<{ pid: number }[]>`select pg_backend_pid() as pid`;
  if (!row) throw new Error('pg_backend_pid returned no row');
  return row.pid;
}

/** Terminates `pid` and waits until the server no longer lists it. */
async function terminate(pid: number): Promise<void> {
  await observer`select pg_terminate_backend(${pid})`;
  for (let attempt = 0; attempt < 100; attempt++) {
    const rows = await observer`select 1 from pg_stat_activity where pid = ${pid}`;
    if (rows.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`backend ${pid} still listed in pg_stat_activity`);
}

async function committedRows(): Promise<number> {
  const [row] = await observer<
    { n: number }[]
  >`select count(*)::int as n from ${observer(PROBE_TABLE)}`;
  return row?.n ?? -1;
}

/** Resolves a promise the caller settles later, and the function that settles it. */
function signal(): { wait: Promise<void>; fire: () => void } {
  let fire!: () => void;
  const wait = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { wait, fire };
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  observer = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  await observer`create table ${observer(PROBE_TABLE)} (id int not null)`;
});

afterEach(async () => {
  await sql?.end({ timeout: 5 });
  await observer`truncate ${observer(PROBE_TABLE)}`;
});

afterAll(async () => {
  await observer?.unsafe(`drop table if exists ${PROBE_TABLE}`);
  await observer?.end({ timeout: 5 });
});

describeIfDb('postgres.js begin() whose backend was terminated', () => {
  it.each(['commit', 'rollback'])(
    'never runs on, or ends with a %s, the transaction the pool reconnected the slot for',
    async (ending) => {
      sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
      const terminated = signal();
      const otherInserted = signal();
      const scopeReturned = signal();
      const otherProbed = signal();
      const otherMayCommit = signal();
      let staleAnswer: number | string = 'not run';

      const deadScope = sql.begin(async (tx) => {
        try {
          await terminate(await backendPid(tx));
          terminated.fire();
          await otherInserted.wait;
          // The commit case sends nothing more, so the scope's own `commit` is what meets the dead
          // flag; a stale statement would fail the scope and turn its ending into a rollback.
          if (ending === 'commit') return;
          staleAnswer = await backendPid(tx).catch((error: { code?: string }) => error.code ?? '');
          throw new Error('scope failed');
        } finally {
          scopeReturned.fire();
        }
      });
      const deadOutcome = deadScope.then(
        () => 'resolved',
        (error: { code?: string }) => error.code ?? 'rejected',
      );

      await terminated.wait;
      let otherPid = 0;
      const other = sql.begin(async (otx) => {
        otherPid = await backendPid(otx);
        await otx`insert into ${otx(PROBE_TABLE)} values (1)`;
        otherInserted.fire();
        await scopeReturned.wait;
        // Let the dead scope send its commit or rollback; on one connection it runs before this.
        await new Promise((resolve) => setTimeout(resolve, 20));
        await otx`select 1`;
        otherProbed.fire();
        await otherMayCommit.wait;
      });

      await otherProbed.wait;
      expect(await deadOutcome).toBe('CONNECTION_CLOSED');
      expect(staleAnswer).not.toBe(otherPid);
      expect(staleAnswer).toBe(ending === 'commit' ? 'not run' : 'CONNECTION_CLOSED');
      expect(await committedRows()).toBe(0);

      otherMayCommit.fire();
      await other;
      expect(await committedRows()).toBe(1);
    },
  );
});
