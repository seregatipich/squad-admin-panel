import { describe, expect, it } from 'vitest';
import type { ParsedBan, RejectedBan } from '../../src/ban-sync/adapters/index.js';
import type { ExistingBanRow } from '../../src/ban-sync/merge.js';
import { planMerge } from '../../src/ban-sync/merge.js';

function ban(overrides: Partial<ParsedBan> = {}): ParsedBan {
  return {
    steamId64: '76561198000000001',
    eosId: null,
    nickname: 'Cheater',
    reason: 'aimbot',
    adminName: 'AdminX',
    issuedAt: null,
    expiresAt: null,
    raw: {},
    ...overrides,
  };
}

function existingRow(overrides: Partial<ExistingBanRow> = {}): ExistingBanRow {
  return {
    id: 'row-1',
    steamId64: '76561198000000001',
    eosId: null,
    nickname: 'Cheater',
    reason: 'aimbot',
    adminName: 'AdminX',
    issuedAt: null,
    expiresAt: null,
    raw: {},
    revokedAt: null,
    ...overrides,
  };
}

describe('planMerge', () => {
  it('queues a brand-new record for insert', () => {
    const plan = planMerge([], [ban()]);
    expect(plan.toInsert).toHaveLength(1);
    expect(plan.toUpdate).toHaveLength(0);
    expect(plan.toRevokeIds).toHaveLength(0);
  });

  it('treats raw that differs only in key order (jsonb round-trip) as unchanged (#34)', () => {
    const plan = planMerge(
      [existingRow({ raw: { id: 'b1', meta: { a: 1, zz: [{ x: 1, y: 2 }] }, reason: 'aimbot' } })],
      [ban({ raw: { reason: 'aimbot', meta: { zz: [{ y: 2, x: 1 }], a: 1 }, id: 'b1' } })],
    );
    expect(plan.toUpdate).toHaveLength(0);
  });

  it('treats a missing incoming raw as the stored {} default', () => {
    const plan = planMerge([existingRow({ raw: {} })], [ban({ raw: undefined })]);
    expect(plan.toUpdate).toHaveLength(0);
  });

  it('still updates when a raw value (or array order) really changes', () => {
    const changedValue = planMerge(
      [existingRow({ raw: { id: 'b1', tags: ['a', 'b'] } })],
      [ban({ raw: { id: 'b2', tags: ['a', 'b'] } })],
    );
    expect(changedValue.toUpdate).toHaveLength(1);
    const reordered = planMerge(
      [existingRow({ raw: { id: 'b1', tags: ['a', 'b'] } })],
      [ban({ raw: { id: 'b1', tags: ['b', 'a'] } })],
    );
    expect(reordered.toUpdate).toHaveLength(1);
  });

  it('does not update an identical record on a repeat sync (0 added / 0 updated)', () => {
    const plan = planMerge([existingRow()], [ban()]);
    expect(plan.toInsert).toHaveLength(0);
    expect(plan.toUpdate).toHaveLength(0);
    expect(plan.toRevokeIds).toHaveLength(0);
  });

  it('queues an update when reason/expiresAt changed', () => {
    const plan = planMerge(
      [existingRow()],
      [ban({ reason: 'teamkilling', expiresAt: new Date('2026-06-01T00:00:00.000Z') })],
    );
    expect(plan.toInsert).toHaveLength(0);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toUpdate[0]).toMatchObject({
      id: 'row-1',
      reason: 'teamkilling',
      revokedAt: null,
    });
  });

  it('revokes (never deletes) a record missing from the source', () => {
    const plan = planMerge([existingRow()], []);
    expect(plan.toInsert).toHaveLength(0);
    expect(plan.toUpdate).toHaveLength(0);
    expect(plan.toRevokeIds).toEqual(['row-1']);
  });

  it('does not re-revoke an already-revoked row', () => {
    const plan = planMerge([existingRow({ revokedAt: new Date('2026-01-01T00:00:00.000Z') })], []);
    expect(plan.toRevokeIds).toHaveLength(0);
  });

  it('clears revokedAt (via toUpdate) when a previously-revoked record reappears', () => {
    const plan = planMerge(
      [existingRow({ revokedAt: new Date('2026-01-01T00:00:00.000Z') })],
      [ban()],
    );
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toUpdate[0]).toMatchObject({ id: 'row-1', revokedAt: null });
    expect(plan.toRevokeIds).toHaveLength(0);
  });

  it('matches keys using the epoch coalesce for a null issuedAt, exactly like the DB dedup index', () => {
    const plan = planMerge([existingRow({ issuedAt: null })], [ban({ issuedAt: null })]);
    // Same steamId64 + null issuedAt on both sides must match the same key
    // (not create a duplicate insert).
    expect(plan.toInsert).toHaveLength(0);
  });

  it('counts duplicate incoming keys (two source rows resolving to the same dedup key) without inserting twice', () => {
    const plan = planMerge([], [ban(), ban()]);
    expect(plan.toInsert).toHaveLength(1);
    expect(plan.skippedDuplicateKeys).toBe(1);
  });

  describe('records the source sent with an unusable expiry', () => {
    const rejection = (overrides: Partial<RejectedBan> = {}): RejectedBan => ({
      steamId64: '76561198000000001',
      eosId: null,
      rejection: 'expires_at 1893456000000 is outside the years 1 to 9999 as unix seconds',
      ...overrides,
    });

    it('keeps the stored ban: no revoke, no update, no insert', () => {
      const plan = planMerge(
        [existingRow({ expiresAt: new Date('2030-01-01T00:00:00.000Z') })],
        [],
        [rejection()],
      );
      expect(plan.toRevokeIds).toEqual([]);
      expect(plan.toUpdate).toEqual([]);
      expect(plan.toInsert).toEqual([]);
    });

    it('protects a stored row whatever its issued_at (a millisecond issued_at reads as no date)', () => {
      const dated = planMerge(
        [existingRow({ issuedAt: new Date('2023-11-14T22:13:20.000Z') })],
        [],
        [rejection()],
      );
      expect(dated.toRevokeIds).toEqual([]);
      const undated = planMerge([existingRow({ issuedAt: null })], [], [rejection()]);
      expect(undated.toRevokeIds).toEqual([]);
    });

    it('protects every stored row of the rejected identity, not only one', () => {
      const plan = planMerge(
        [
          existingRow({ id: 'row-1', issuedAt: new Date('2023-01-01T00:00:00.000Z') }),
          existingRow({ id: 'row-2', issuedAt: new Date('2024-01-01T00:00:00.000Z') }),
          existingRow({ id: 'row-3', issuedAt: null }),
        ],
        [],
        [rejection()],
      );
      expect(plan.toRevokeIds).toEqual([]);
    });

    describe('matches a stored row that shares either id with a rejected record', () => {
      const EOS = 'a'.repeat(32);
      const storedBoth = existingRow({
        id: 'row-both',
        steamId64: '76561198000000001',
        eosId: EOS,
      });
      const storedSteamOnly = existingRow({ id: 'row-steam', steamId64: '76561198000000001' });
      const storedEosOnly = existingRow({ id: 'row-eos', steamId64: null, eosId: EOS });

      it('a steam-only record protects a stored steam+eos row', () => {
        const plan = planMerge([storedBoth], [], [rejection()]);
        expect(plan.toRevokeIds).toEqual([]);
      });

      it('an eos-only record protects a stored steam+eos row', () => {
        const plan = planMerge([storedBoth], [], [rejection({ steamId64: null, eosId: EOS })]);
        expect(plan.toRevokeIds).toEqual([]);
      });

      it('a steam+eos record protects a stored steam-only and a stored eos-only row', () => {
        const plan = planMerge([storedSteamOnly, storedEosOnly], [], [rejection({ eosId: EOS })]);
        expect(plan.toRevokeIds).toEqual([]);
      });

      it('does not protect a row that shares neither id', () => {
        const plan = planMerge(
          [existingRow(), storedEosOnly],
          [],
          [rejection({ steamId64: null, eosId: 'b'.repeat(32) })],
        );
        expect(plan.toRevokeIds).toEqual(['row-1', 'row-eos']);
      });

      it('does not match two null ids as the same identity', () => {
        const plan = planMerge(
          [existingRow({ id: 'row-null-eos', eosId: null })],
          [],
          [rejection({ steamId64: null, eosId: EOS })],
        );
        expect(plan.toRevokeIds).toEqual(['row-null-eos']);
      });
    });

    it('protects only the rejected identity: other absent rows are still revoked', () => {
      const plan = planMerge(
        [existingRow(), existingRow({ id: 'row-2', steamId64: '76561198000000002' })],
        [],
        [rejection()],
      );
      expect(plan.toRevokeIds).toEqual(['row-2']);
    });

    it('does not insert a ban that was never stored', () => {
      const plan = planMerge([], [], [rejection()]);
      expect(plan.toInsert).toEqual([]);
    });

    it('does not reinstate a revoked row', () => {
      const plan = planMerge(
        [existingRow({ revokedAt: new Date('2026-01-01T00:00:00.000Z') })],
        [],
        [rejection()],
      );
      expect(plan.toUpdate).toEqual([]);
    });
  });
});
