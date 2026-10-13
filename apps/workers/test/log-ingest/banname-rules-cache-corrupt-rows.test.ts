import type { DatabaseClient } from '@squad/db';
import { describe, expect, it, vi } from 'vitest';
import { BannedNameRuleCache } from '../../src/log-ingest/banname/rules-cache.js';

/**
 * `banned_name_rules.match_type` and `.action` are CHECK-constrained, so a row
 * with another value cannot be inserted through SQL here; the cache is fed the
 * row a hand-edited or restored database could still hold.
 */
function dbWithRows(rows: unknown[]): DatabaseClient {
  const chain: Record<string, unknown> = { orderBy: vi.fn(async () => rows) };
  for (const method of ['from', 'where']) chain[method] = vi.fn(() => chain);
  return { select: vi.fn(() => chain) } as unknown as DatabaseClient;
}

const validRule = {
  id: 'rule-valid',
  pattern: 'cheater',
  matchType: 'substring',
  reason: null,
  action: 'kick',
};

describe('BannedNameRuleCache with corrupt rule rows', () => {
  it('skips a rule with an unknown action instead of turning it into a kick', async () => {
    const onInvalidRule = vi.fn();
    const cache = new BannedNameRuleCache(
      dbWithRows([{ ...validRule, id: 'rule-corrupt', action: 'ban' }]),
      0,
      {},
      onInvalidRule,
    );

    expect(await cache.match('Cheater123')).toBeNull();
    expect(onInvalidRule).toHaveBeenCalledWith('rule-corrupt', 'unknown action "ban"');
  });

  it('skips a rule with an unknown match type instead of turning it into an exact match', async () => {
    const onInvalidRule = vi.fn();
    const cache = new BannedNameRuleCache(
      dbWithRows([
        { ...validRule, id: 'rule-corrupt', matchType: 'prefix', pattern: 'cheater123' },
      ]),
      0,
      {},
      onInvalidRule,
    );

    expect(await cache.match('cheater123')).toBeNull();
    expect(onInvalidRule).toHaveBeenCalledWith('rule-corrupt', 'unknown match_type "prefix"');
  });

  it('keeps enforcing the valid rules around a corrupt one', async () => {
    const onInvalidRule = vi.fn();
    const cache = new BannedNameRuleCache(
      dbWithRows([{ ...validRule, id: 'rule-corrupt', action: 'ban' }, validRule]),
      0,
      {},
      onInvalidRule,
    );

    expect(await cache.match('Cheater123')).toMatchObject({ ruleId: 'rule-valid', action: 'kick' });
    expect(onInvalidRule).toHaveBeenCalledTimes(1);
  });

  it('skips a corrupt rule without a report hook', async () => {
    const cache = new BannedNameRuleCache(dbWithRows([{ ...validRule, action: 'ban' }]), 0);

    expect(await cache.match('Cheater123')).toBeNull();
  });
});
