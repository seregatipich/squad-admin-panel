import { describe, expect, it, vi } from 'vitest';
import { FetchSourceError } from '../../src/ban-sync/fetch-source.js';
import type { ExistingBanRow } from '../../src/ban-sync/merge.js';
import {
  ALERT_CONSECUTIVE_FAILURE_THRESHOLD,
  MASS_REVOKE_MIN_ROWS,
  type SyncSourceDeps,
  syncSource,
} from '../../src/ban-sync/sync-source.js';

/** Active ban rows whose SteamIDs follow `76561198000000001` upwards. */
function activeBans(count: number): ExistingBanRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `ban-${index + 1}`,
    steamId64: String(76561198000000001n + BigInt(index)),
    eosId: null,
    nickname: null,
    reason: null,
    adminName: null,
    issuedAt: null,
    expiresAt: null,
    raw: { line: `Banned:${String(76561198000000001n + BigInt(index))}:0` },
    revokedAt: null,
  }));
}

/** A Bans.cfg body listing the first `count` SteamIDs of {@link activeBans}. */
function bansCfg(count: number): string {
  return activeBans(count)
    .map((row) => `Banned:${row.steamId64}:0`)
    .join('\n');
}

function makeSource(overrides: Partial<Parameters<typeof syncSource>[1]> = {}) {
  return {
    id: 'source-1',
    name: 'RuBans',
    url: 'https://example.com/bans.cfg',
    format: 'squad_bans_cfg' as const,
    authHeaderEncrypted: null,
    parserConfig: {},
    consecutiveFailures: 0,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<SyncSourceDeps> = {}): SyncSourceDeps {
  return {
    now: () => new Date('2026-07-14T12:00:00.000Z'),
    decryptAuthHeader: vi.fn().mockReturnValue('Bearer token'),
    fetchBanList: vi.fn().mockResolvedValue({
      text: 'Banned:76561198000000001:0',
      bytes: 27,
      durationMs: 42,
    }),
    loadExistingBans: vi.fn().mockResolvedValue([]),
    applyMergePlan: vi.fn().mockResolvedValue({ added: 1, updated: 0, revoked: 0 }),
    updateSourceOk: vi.fn().mockResolvedValue(undefined),
    updateSourceError: vi.fn().mockResolvedValue(undefined),
    persistAndPublish: vi.fn().mockResolvedValue(undefined),
    raiseFailureAlert: vi.fn().mockResolvedValue(0),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  };
}

describe('syncSource', () => {
  it('on success: resets consecutiveFailures, updates the source row ok, and emits bansync.completed', async () => {
    const deps = makeDeps({ onSyncComplete: vi.fn().mockResolvedValue(undefined) });
    const report = await syncSource(deps, makeSource());

    expect(report.ok).toBe(true);
    expect(report.added).toBe(1);
    expect(deps.updateSourceOk).toHaveBeenCalledWith(
      'source-1',
      expect.objectContaining({ importedCount: 1 }),
    );
    expect(deps.updateSourceError).not.toHaveBeenCalled();
    expect(deps.persistAndPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'bansync.completed',
        payload: expect.objectContaining({
          source_id: 'source-1',
          added: 1,
          updated: 0,
          revoked: 0,
          duration_ms: 42,
          bytes: 27,
        }),
      }),
    );
    expect(deps.raiseFailureAlert).not.toHaveBeenCalled();
    expect(deps.onSyncComplete).toHaveBeenCalledOnce();
  });

  it('a sync that changed nothing marks the source ok but neither bumps the cache version nor publishes bansync.completed', async () => {
    const deps = makeDeps({
      applyMergePlan: vi.fn().mockResolvedValue({ added: 0, updated: 0, revoked: 0 }),
      onSyncComplete: vi.fn().mockResolvedValue(undefined),
    });

    const report = await syncSource(deps, makeSource());

    expect(report.ok).toBe(true);
    expect(deps.updateSourceOk).toHaveBeenCalledOnce();
    expect(deps.onSyncComplete).not.toHaveBeenCalled();
    expect(deps.persistAndPublish).not.toHaveBeenCalled();
  });

  it.each([
    ['an update', { added: 0, updated: 1, revoked: 0 }],
    ['a revoke', { added: 0, updated: 0, revoked: 1 }],
  ])(
    '%s alone still bumps the cache version and publishes bansync.completed',
    async (_name, applied) => {
      const deps = makeDeps({
        applyMergePlan: vi.fn().mockResolvedValue(applied),
        onSyncComplete: vi.fn().mockResolvedValue(undefined),
      });

      await syncSource(deps, makeSource());

      expect(deps.onSyncComplete).toHaveBeenCalledOnce();
      expect(deps.persistAndPublish).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'bansync.completed' }),
      );
    },
  );

  it('on fetch error: records last_sync_status=error with the message, increments consecutiveFailures, emits bansync.failed', async () => {
    const deps = makeDeps({
      fetchBanList: vi.fn().mockRejectedValue(new FetchSourceError('http_status', 'HTTP 500')),
    });
    const report = await syncSource(deps, makeSource({ consecutiveFailures: 1 }));

    expect(report.ok).toBe(false);
    expect(report.error).toBe('HTTP 500');
    expect(deps.updateSourceError).toHaveBeenCalledWith(
      'source-1',
      expect.objectContaining({ lastSyncError: 'HTTP 500', consecutiveFailures: 2 }),
    );
    expect(deps.persistAndPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'bansync.failed',
        payload: expect.objectContaining({ consecutive_failures: 2, error: 'HTTP 500' }),
      }),
    );
  });

  it('raises the AUTO-3 alert exactly on the 3rd consecutive failure, not the 2nd or the 4th', async () => {
    const failingDeps = makeDeps({
      fetchBanList: vi.fn().mockRejectedValue(new Error('boom')),
    });

    await syncSource(failingDeps, makeSource({ consecutiveFailures: 1 })); // -> 2nd failure
    expect(failingDeps.raiseFailureAlert).not.toHaveBeenCalled();

    await syncSource(failingDeps, makeSource({ consecutiveFailures: 2 })); // -> 3rd failure
    expect(failingDeps.raiseFailureAlert).toHaveBeenCalledTimes(1);
    expect(failingDeps.raiseFailureAlert).toHaveBeenCalledWith(
      { id: 'source-1', name: 'RuBans' },
      'boom',
      ALERT_CONSECUTIVE_FAILURE_THRESHOLD,
    );

    await syncSource(failingDeps, makeSource({ consecutiveFailures: 3 })); // -> 4th failure
    expect(failingDeps.raiseFailureAlert).toHaveBeenCalledTimes(1);
  });

  it('surfaces a size-limit fetch error as a typed, readable lastSyncError', async () => {
    const deps = makeDeps({
      fetchBanList: vi
        .fn()
        .mockRejectedValue(new FetchSourceError('size_limit_exceeded', 'body exceeded 20MB cap')),
    });
    const report = await syncSource(deps, makeSource());
    expect(report.error).toBe('body exceeded 20MB cap');
  });

  it('surfaces a timeout fetch error as a typed, readable lastSyncError', async () => {
    const deps = makeDeps({
      fetchBanList: vi.fn().mockRejectedValue(new FetchSourceError('timeout', 'fetch timed out')),
    });
    const report = await syncSource(deps, makeSource());
    expect(report.error).toBe('fetch timed out');
  });

  describe('a record whose expires_at is a millisecond epoch', () => {
    const temporaryBan = { ...activeBans(1)[0], expiresAt: new Date(1_893_456_000 * 1000) };
    const body = (records: unknown[]) => ({
      text: JSON.stringify(records),
      bytes: 80,
      durationMs: 5,
    });

    it('keeps the stored temporary ban, counts the record as skipped and logs the reason', async () => {
      const warn = vi.fn();
      const deps = makeDeps({
        fetchBanList: vi.fn().mockResolvedValue(
          body([
            { steam_id64: temporaryBan.steamId64, expires_at: 1_893_456_000_000 },
            { steam_id64: '76561198000000002', expires_at: 1_893_456_000 },
          ]),
        ),
        loadExistingBans: vi.fn().mockResolvedValue([temporaryBan]),
        log: { warn },
      });

      const report = await syncSource(deps, makeSource({ format: 'json_generic' }));

      expect(report).toMatchObject({ ok: true, skipped: 1 });
      const plan = vi.mocked(deps.applyMergePlan).mock.calls[0]?.[1];
      expect(plan?.toRevokeIds).toEqual([]);
      expect(plan?.toUpdate).toEqual([]);
      expect(plan?.toInsert.map((ban) => ban.steamId64)).toEqual(['76561198000000002']);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: 'source-1',
          rejected: 1,
          samples: [
            expect.objectContaining({
              steamId64: temporaryBan.steamId64,
              rejection: expect.stringContaining('outside the years 1 to 9999'),
            }),
          ],
        }),
        expect.stringContaining('unusable expiry'),
      );
    });

    const storedIn2023 = {
      ...activeBans(1)[0],
      issuedAt: new Date('2023-11-14T22:13:20.000Z'),
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    };
    const otherSteamId = '76561198000000002';
    const MS_ISSUED = 1_700_000_000_000;
    const MS_EXPIRES = 1_893_456_000_000;

    it.each([
      [
        'json_generic',
        {},
        JSON.stringify([
          { steam_id64: storedIn2023.steamId64, issued_at: MS_ISSUED, expires_at: MS_EXPIRES },
          { steam_id64: otherSteamId },
        ]),
      ],
      [
        'battlemetrics_json',
        {},
        JSON.stringify({
          data: [
            {
              attributes: {
                identifiers: [{ type: 'steamID', identifier: storedIn2023.steamId64 }],
                timestamp: MS_ISSUED,
                expires: MS_EXPIRES,
              },
            },
            { attributes: { identifiers: [{ type: 'steamID', identifier: otherSteamId }] } },
          ],
        }),
      ],
      [
        'csv',
        { csv: { columns: { steam_id64: 'steam', issued_at: 'issued', expires_at: 'exp' } } },
        `steam,issued,exp\n${storedIn2023.steamId64},${MS_ISSUED},${MS_EXPIRES}\n${otherSteamId},,`,
      ],
    ])(
      '%s: keeps the stored ban when issued_at and expires_at are both milliseconds (#239)',
      async (format, parserConfig, text) => {
        const deps = makeDeps({
          fetchBanList: vi.fn().mockResolvedValue({ text, bytes: text.length, durationMs: 5 }),
          loadExistingBans: vi.fn().mockResolvedValue([storedIn2023]),
        });

        const report = await syncSource(
          deps,
          makeSource({ format: format as 'json_generic', parserConfig }),
        );

        expect(report).toMatchObject({ ok: true, skipped: 1 });
        const plan = vi.mocked(deps.applyMergePlan).mock.calls[0]?.[1];
        expect(plan?.toRevokeIds).toEqual([]);
        expect(plan?.toUpdate).toEqual([]);
        expect(plan?.toInsert.map((ban) => ban.steamId64)).toEqual([otherSteamId]);
      },
    );

    it('counts every rejected record but names only the first 5 in the warn log', async () => {
      const warn = vi.fn();
      const stored = activeBans(7);
      const records = [
        ...stored.map((row) => ({ steam_id64: row.steamId64, expires_at: MS_EXPIRES })),
        { steam_id64: otherSteamId },
      ];
      const deps = makeDeps({
        fetchBanList: vi.fn().mockResolvedValue(body(records)),
        loadExistingBans: vi.fn().mockResolvedValue(stored),
        log: { warn },
      });

      const report = await syncSource(deps, makeSource({ format: 'json_generic' }));

      expect(report).toMatchObject({ ok: true, skipped: 7 });
      const logged = warn.mock.calls[0]?.[0];
      expect(logged.rejected).toBe(7);
      expect(logged.samples.map((sample: { steamId64: string }) => sample.steamId64)).toEqual(
        stored.slice(0, 5).map((row) => row.steamId64),
      );
    });

    it('fails the sync instead of revoking when every record is rejected', async () => {
      const deps = makeDeps({
        fetchBanList: vi
          .fn()
          .mockResolvedValue(body([{ steam_id64: temporaryBan.steamId64, expires_at: 1e12 }])),
        loadExistingBans: vi.fn().mockResolvedValue([temporaryBan]),
      });

      const report = await syncSource(deps, makeSource({ format: 'json_generic' }));

      expect(report.ok).toBe(false);
      expect(report.error).toMatch(/none of the 1 rows parsed into a ban/);
      expect(deps.applyMergePlan).not.toHaveBeenCalled();
    });
  });

  it('decrypts the auth header when present and passes it to fetchBanList', async () => {
    const deps = makeDeps();
    await syncSource(deps, makeSource({ authHeaderEncrypted: Buffer.from('blob') }));
    expect(deps.decryptAuthHeader).toHaveBeenCalledWith(Buffer.from('blob'));
    expect(deps.fetchBanList).toHaveBeenCalledWith('https://example.com/bans.cfg', 'Bearer token');
  });

  it('keeps a merged sync successful when publishing the completion event fails (#856)', async () => {
    const deps = makeDeps({
      persistAndPublish: vi.fn().mockRejectedValue(new Error('redis down')),
      diag: { emit: vi.fn().mockRejectedValue(new Error('redis down')) },
    });

    const report = await syncSource(deps, makeSource({ consecutiveFailures: 2 }));

    expect(report.ok).toBe(true);
    expect(deps.updateSourceOk).toHaveBeenCalledOnce();
    expect(deps.updateSourceError).not.toHaveBeenCalled();
    expect(deps.raiseFailureAlert).not.toHaveBeenCalled();
  });

  it('never rejects when recording a failure fails too (#856)', async () => {
    const deps = makeDeps({
      fetchBanList: vi.fn().mockRejectedValue(new FetchSourceError('network', 'ECONNRESET')),
      updateSourceError: vi.fn().mockRejectedValue(new Error('db down')),
      persistAndPublish: vi.fn().mockRejectedValue(new Error('db down')),
      diag: { emit: vi.fn().mockRejectedValue(new Error('redis down')) },
      raiseFailureAlert: vi.fn().mockRejectedValue(new Error('db down')),
    });

    const report = await syncSource(
      deps,
      makeSource({ consecutiveFailures: ALERT_CONSECUTIVE_FAILURE_THRESHOLD - 1 }),
    );

    expect(report).toMatchObject({ ok: false, error: 'ECONNRESET' });
    expect(deps.raiseFailureAlert).toHaveBeenCalledOnce();
  });

  describe('mass-revoke guard', () => {
    function listing(text: string) {
      return vi.fn().mockResolvedValue({ text, bytes: text.length, durationMs: 5 });
    }

    it('refuses an empty list while the source has active bans and counts it as a failure', async () => {
      const deps = makeDeps({
        fetchBanList: listing(''),
        loadExistingBans: vi.fn().mockResolvedValue(activeBans(3)),
      });

      const report = await syncSource(
        deps,
        makeSource({ consecutiveFailures: ALERT_CONSECUTIVE_FAILURE_THRESHOLD - 1 }),
      );

      expect(report.ok).toBe(false);
      expect(report.error).toMatch(/returned no bans while 3 are active/);
      expect(deps.applyMergePlan).not.toHaveBeenCalled();
      expect(deps.updateSourceOk).not.toHaveBeenCalled();
      expect(deps.updateSourceError).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ consecutiveFailures: ALERT_CONSECUTIVE_FAILURE_THRESHOLD }),
      );
      expect(deps.raiseFailureAlert).toHaveBeenCalledOnce();
    });

    it('refuses a body whose every row was skipped (e.g. an HTML maintenance page)', async () => {
      const deps = makeDeps({
        fetchBanList: listing('<html><body>Down for maintenance</body></html>'),
        loadExistingBans: vi.fn().mockResolvedValue(activeBans(3)),
      });

      const report = await syncSource(deps, makeSource());

      expect(report.ok).toBe(false);
      expect(report.error).toMatch(/none of the 1 rows parsed/);
      expect(deps.applyMergePlan).not.toHaveBeenCalled();
    });

    it('refuses a sync that would revoke more than half of the active bans', async () => {
      const active = MASS_REVOKE_MIN_ROWS * 2;
      const kept = MASS_REVOKE_MIN_ROWS - 1;
      const deps = makeDeps({
        fetchBanList: listing(bansCfg(kept)),
        loadExistingBans: vi.fn().mockResolvedValue(activeBans(active)),
      });

      const report = await syncSource(deps, makeSource());

      expect(report.ok).toBe(false);
      expect(report.error).toMatch(
        new RegExp(`would revoke ${active - kept} of ${active} active bans`),
      );
      expect(deps.applyMergePlan).not.toHaveBeenCalled();
    });

    it('applies a revoke of exactly half of the active bans', async () => {
      const active = MASS_REVOKE_MIN_ROWS * 2;
      const deps = makeDeps({
        fetchBanList: listing(bansCfg(active / 2)),
        loadExistingBans: vi.fn().mockResolvedValue(activeBans(active)),
      });

      const report = await syncSource(deps, makeSource());

      expect(report.ok).toBe(true);
      expect(deps.applyMergePlan).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ toRevokeIds: expect.any(Array) }),
      );
      const plan = vi.mocked(deps.applyMergePlan).mock.calls[0]?.[1];
      expect(plan?.toRevokeIds).toHaveLength(active / 2);
    });

    it('applies a small source losing most of its bans below the mass-revoke floor', async () => {
      const deps = makeDeps({
        fetchBanList: listing(bansCfg(1)),
        loadExistingBans: vi.fn().mockResolvedValue(activeBans(4)),
      });

      const report = await syncSource(deps, makeSource());

      expect(report.ok).toBe(true);
      expect(vi.mocked(deps.applyMergePlan).mock.calls[0]?.[1].toRevokeIds).toEqual([
        'ban-2',
        'ban-3',
        'ban-4',
      ]);
    });

    it('applies a mass revoke when the source opts in with parser_config.allow_mass_revoke', async () => {
      const active = MASS_REVOKE_MIN_ROWS * 2;
      const kept = MASS_REVOKE_MIN_ROWS - 1;
      const deps = makeDeps({
        fetchBanList: listing(bansCfg(kept)),
        loadExistingBans: vi.fn().mockResolvedValue(activeBans(active)),
        applyMergePlan: vi.fn().mockResolvedValue({ added: 0, updated: 0, revoked: active - kept }),
      });

      const report = await syncSource(
        deps,
        makeSource({ parserConfig: { allow_mass_revoke: true } }),
      );

      expect(report.ok).toBe(true);
      expect(report.revoked).toBe(active - kept);
      const plan = vi.mocked(deps.applyMergePlan).mock.calls[0]?.[1];
      expect(plan?.toRevokeIds).toHaveLength(active - kept);
    });

    it('applies an empty list over active bans when the source opts in', async () => {
      const deps = makeDeps({
        fetchBanList: listing(''),
        loadExistingBans: vi.fn().mockResolvedValue(activeBans(3)),
        applyMergePlan: vi.fn().mockResolvedValue({ added: 0, updated: 0, revoked: 3 }),
      });

      const report = await syncSource(
        deps,
        makeSource({ parserConfig: { allow_mass_revoke: true } }),
      );

      expect(report.ok).toBe(true);
      expect(vi.mocked(deps.applyMergePlan).mock.calls[0]?.[1].toRevokeIds).toHaveLength(3);
    });

    it.each([
      ['false', false],
      ['the string "true"', 'true'],
      ['1', 1],
    ])('keeps the guard on when allow_mass_revoke is %s', async (_label, value) => {
      const active = MASS_REVOKE_MIN_ROWS * 2;
      const deps = makeDeps({
        fetchBanList: listing(bansCfg(MASS_REVOKE_MIN_ROWS - 1)),
        loadExistingBans: vi.fn().mockResolvedValue(activeBans(active)),
      });

      const report = await syncSource(
        deps,
        makeSource({ parserConfig: { allow_mass_revoke: value } }),
      );

      expect(report.ok).toBe(false);
      expect(deps.applyMergePlan).not.toHaveBeenCalled();
    });

    it('applies an empty list when the source has no active bans', async () => {
      const deps = makeDeps({
        fetchBanList: listing(''),
        loadExistingBans: vi.fn().mockResolvedValue([]),
        applyMergePlan: vi.fn().mockResolvedValue({ added: 0, updated: 0, revoked: 0 }),
      });

      const report = await syncSource(deps, makeSource());

      expect(report.ok).toBe(true);
      expect(deps.applyMergePlan).toHaveBeenCalledOnce();
    });
  });

  it('keeps a merged sync successful when marking the source ok fails', async () => {
    const warn = vi.fn();
    const deps = makeDeps({
      updateSourceOk: vi.fn().mockRejectedValue(new Error('db blip')),
      log: { warn },
    });

    const report = await syncSource(
      deps,
      makeSource({ consecutiveFailures: ALERT_CONSECUTIVE_FAILURE_THRESHOLD - 1 }),
    );

    expect(report.ok).toBe(true);
    expect(deps.updateSourceError).not.toHaveBeenCalled();
    expect(deps.raiseFailureAlert).not.toHaveBeenCalled();
    expect(deps.persistAndPublish).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'bansync.completed' }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ step: 'status_ok', err: 'db blip' }),
      'ban-sync side effect failed',
    );
  });
});
