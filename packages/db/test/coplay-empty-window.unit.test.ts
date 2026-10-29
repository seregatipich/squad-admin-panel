import type postgres from 'postgres';
import { expect, it } from 'vitest';
import { explainCoplayWindow, recomputeCoplayWindow } from '../src/coplay/aggregate.js';

// A window whose last day precedes its first day is empty: both functions return before they
// touch the connection, so a client that fails on any use proves no query was issued.
const unusedSql = new Proxy(() => undefined, {
  get() {
    throw new Error('the connection must not be used for an empty window');
  },
  apply() {
    throw new Error('the connection must not be used for an empty window');
  },
}) as unknown as postgres.Sql;

const EMPTY_WINDOW = { fromDay: '2026-07-05', toDay: '2026-07-04' };

it('recomputeCoplayWindow writes nothing for an empty window', async () => {
  await expect(recomputeCoplayWindow(unusedSql, EMPTY_WINDOW)).resolves.toBe(0);
});

it('explainCoplayWindow returns no plan for an empty window', async () => {
  await expect(explainCoplayWindow(unusedSql, EMPTY_WINDOW)).resolves.toEqual([]);
});
