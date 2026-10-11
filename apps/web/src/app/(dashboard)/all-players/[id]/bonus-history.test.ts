import { describe, expect, it } from 'vitest';
import {
  type BonusFilters,
  type BonusTransaction,
  buildBonusQuery,
  canAfford,
  EMPTY_BONUS_FILTERS,
  formatAmount,
  isCredit,
  matchesFilters,
  mergeBonusPage,
  parseAdjustResponse,
  parseBalance,
  parseBonusPage,
  parsePurchaseResponse,
  parseShopTiers,
  prependTransaction,
  purchaseErrorText,
  sourceLabel,
  typeLabel,
  validateAdjust,
} from './bonus-history';

function filters(overrides: Partial<BonusFilters> = {}): BonusFilters {
  return { ...EMPTY_BONUS_FILTERS, ...overrides };
}

function tx(id: number, overrides: Partial<BonusTransaction> = {}): BonusTransaction {
  return {
    id,
    player_id: 'p1',
    amount: 10,
    type: 'earn_online',
    reference_type: 'daily_presence',
    reference_id: '2026-07-01',
    comment: null,
    actor_player_id: null,
    created_at: '2026-07-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('buildBonusQuery', () => {
  it('emits only the limit when filters are empty', () => {
    expect(buildBonusQuery(EMPTY_BONUS_FILTERS)).toBe('?limit=50');
  });

  it('includes type and a from/to window as ISO bounds', () => {
    const q = buildBonusQuery(filters({ type: 'adjust', from: '2026-06-01', to: '2026-06-30' }));
    const params = new URLSearchParams(q.slice(1));
    expect(params.get('type')).toBe('adjust');
    expect(params.get('from')).toBe(new Date(2026, 5, 1, 0, 0, 0, 0).toISOString());
    expect(params.get('to')).toBe(new Date(2026, 5, 30, 23, 59, 59, 999).toISOString());
  });

  it('appends the before cursor when provided', () => {
    const q = buildBonusQuery(EMPTY_BONUS_FILTERS, 42);
    expect(new URLSearchParams(q.slice(1)).get('before')).toBe('42');
  });

  it('omits the cursor when null', () => {
    expect(
      new URLSearchParams(buildBonusQuery(EMPTY_BONUS_FILTERS, null).slice(1)).has('before'),
    ).toBe(false);
  });
});

describe('mergeBonusPage', () => {
  it('replaces on refresh and dedupes', () => {
    const merged = mergeBonusPage([tx(3)], [tx(2), tx(2), tx(1)], false);
    expect(merged.map((row) => row.id)).toEqual([2, 1]);
  });

  it('appends without duplicating on load-more', () => {
    const merged = mergeBonusPage([tx(3), tx(2)], [tx(2), tx(1)], true);
    expect(merged.map((row) => row.id)).toEqual([3, 2, 1]);
  });
});

describe('prependTransaction', () => {
  it('adds a fresh row to the front', () => {
    expect(prependTransaction([tx(2)], tx(3)).map((row) => row.id)).toEqual([3, 2]);
  });

  it('is a no-op for an already present id', () => {
    const prev = [tx(3)];
    expect(prependTransaction(prev, tx(3))).toBe(prev);
  });
});

describe('labels and formatting', () => {
  it('translates known types', () => {
    expect(typeLabel('adjust')).toBe('Корректировка');
    expect(typeLabel('earn_boost')).toBe('Буст');
  });

  it('falls back to the raw type', () => {
    expect(typeLabel('mystery')).toBe('mystery');
  });

  it('classifies credits', () => {
    expect(isCredit('earn_online')).toBe(true);
    expect(isCredit('adjust')).toBe(false);
    expect(isCredit('spend')).toBe(false);
  });

  it('formats the source with a reference id', () => {
    expect(sourceLabel({ reference_type: 'daily_presence', reference_id: '2026-07-01' })).toBe(
      'Начисление за день · 2026-07-01',
    );
  });

  // Regression (#463): VIP-subscription charges (API purchase and the
  // role-expirer renewal) used to show the raw `vip_subscription` code.
  it('labels a VIP-subscription charge in Russian', () => {
    expect(sourceLabel({ reference_type: 'vip_subscription', reference_id: 'sub-1' })).toBe(
      'VIP-подписка · sub-1',
    );
  });

  it('renders a dash for a missing reference', () => {
    expect(sourceLabel({ reference_type: null, reference_id: null })).toBe('—');
  });

  it('prefixes positive amounts with a plus sign', () => {
    expect(formatAmount(25)).toBe('+25');
    expect(formatAmount(-25)).toBe('-25');
  });
});

describe('validateAdjust', () => {
  it('accepts a signed integer with a comment', () => {
    expect(validateAdjust('-15', ' correction ')).toEqual({ amount: -15, comment: 'correction' });
  });

  it('rejects a blank amount', () => {
    expect(validateAdjust('', 'x')).toBe('Укажите сумму корректировки.');
  });

  it('rejects a non-integer amount', () => {
    expect(validateAdjust('1.5', 'x')).toBe('Сумма должна быть целым числом.');
  });

  it('rejects zero', () => {
    expect(validateAdjust('0', 'x')).toBe('Сумма не может быть нулевой.');
  });

  it('rejects a blank comment', () => {
    expect(validateAdjust('10', '   ')).toBe('Комментарий обязателен.');
  });

  it('rejects an amount beyond the server int32 bound', () => {
    expect(validateAdjust('1e20', 'x')).toBe('Сумма не может превышать 2147483647 по модулю.');
    expect(validateAdjust('-2147483648', 'x')).toBe(
      'Сумма не может превышать 2147483647 по модулю.',
    );
  });

  it('accepts the int32 bound itself', () => {
    expect(validateAdjust('2147483647', 'x')).toEqual({ amount: 2147483647, comment: 'x' });
    expect(validateAdjust('-2147483647', 'x')).toEqual({ amount: -2147483647, comment: 'x' });
  });
});

describe('canAfford', () => {
  it('affirms when the balance covers the price', () => {
    expect(canAfford(100, 100)).toBe(true);
    expect(canAfford(150, 100)).toBe(true);
  });

  it('denies when the balance is short', () => {
    expect(canAfford(99, 100)).toBe(false);
    expect(canAfford(0, 1)).toBe(false);
  });

  it('denies while the balance or price is unknown', () => {
    expect(canAfford(null, 100)).toBe(false);
    expect(canAfford(100, null)).toBe(false);
    expect(canAfford(100, undefined)).toBe(false);
  });
});

describe('purchaseErrorText', () => {
  it('maps every purchase error code to Russian text', () => {
    for (const code of [
      'economy_disabled',
      'tier_not_found',
      'tier_not_purchasable',
      'role_grants_panel_access',
      'insufficient_balance',
      'role_permanent',
      'role_conflict',
      'player_not_found',
      'forbidden',
    ]) {
      const text = purchaseErrorText(code);
      expect(text).not.toContain(code);
      expect(text.length).toBeGreaterThan(0);
    }
    expect(purchaseErrorText('insufficient_balance')).toBe('Недостаточно бонусов для покупки.');
    expect(purchaseErrorText('role_conflict')).toBe(
      'У игрока уже есть другая роль. Сначала снимите её.',
    );
  });

  it('falls back to Russian text without the raw code for unknown errors', () => {
    const text = purchaseErrorText('mystery_code');
    expect(text).not.toContain('mystery_code');
    expect(text).toMatch(/[а-я]/i);
  });
});

describe('matchesFilters (#437)', () => {
  it('matches everything against empty filters', () => {
    expect(matchesFilters(tx(1), EMPTY_BONUS_FILTERS)).toBe(true);
  });

  it('rejects a transaction of the wrong type', () => {
    expect(matchesFilters(tx(1, { type: 'earn_online' }), filters({ type: 'spend' }))).toBe(false);
  });

  it('rejects a transaction outside the applied date range', () => {
    const applied = filters({ from: '2026-08-01', to: '2026-08-31' });
    expect(matchesFilters(tx(1, { created_at: '2026-07-15T00:00:00.000Z' }), applied)).toBe(false);
    expect(matchesFilters(tx(1, { created_at: '2026-08-15T00:00:00.000Z' }), applied)).toBe(true);
  });
});

describe('response parsers (#438)', () => {
  it('parseBonusPage accepts a well-formed page and rejects other shapes', () => {
    expect(parseBonusPage({ items: [], next_cursor: null })).toEqual({
      items: [],
      next_cursor: null,
    });
    expect(parseBonusPage({ items: [], next_cursor: 5 })?.next_cursor).toBe(5);
    expect(parseBonusPage({ items: 'x', next_cursor: null })).toBeNull();
    expect(parseBonusPage({ items: [], next_cursor: 'a' })).toBeNull();
    expect(parseBonusPage('<html>')).toBeNull();
    expect(parseBonusPage(null)).toBeNull();
  });

  it('parseBalance requires a numeric balance', () => {
    expect(parseBalance({ balance: 7 })).toBe(7);
    expect(parseBalance({ balance: '7' })).toBeNull();
    expect(parseBalance(undefined)).toBeNull();
  });

  it('parseShopTiers requires a tiers array', () => {
    expect(parseShopTiers({ tiers: [] })).toEqual([]);
    expect(parseShopTiers({ tiers: null })).toBeNull();
    expect(parseShopTiers([])).toBeNull();
  });

  it('parseAdjustResponse requires balance and transaction', () => {
    const tx = { id: 1 };
    expect(parseAdjustResponse({ player_id: 'p', balance: 3, transaction: tx })?.balance).toBe(3);
    expect(parseAdjustResponse({ player_id: 'p', balance: 3 })).toBeNull();
    expect(parseAdjustResponse({ balance: 'x', transaction: tx })).toBeNull();
  });

  it('parsePurchaseResponse requires ok and a numeric balance', () => {
    const ok = { ok: true, balance: 1, role_id: 'r', role_expires_at: 'd' };
    expect(parsePurchaseResponse(ok)).toEqual(ok);
    expect(parsePurchaseResponse({ ...ok, balance: null })).toBeNull();
    expect(parsePurchaseResponse({ balance: 1 })).toBeNull();
  });
});
