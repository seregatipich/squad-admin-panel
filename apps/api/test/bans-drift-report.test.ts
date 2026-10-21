import { isBanInForce } from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import { findBanDrift, type LedgerBan } from '../src/lib/bans-drift-report.js';

const NOW = new Date('2026-10-19T12:00:00.000Z');
const NOW_UNIX = Math.floor(NOW.getTime() / 1000);
const STEAM = '76561198000000001';
const EOS = '0002d8c200e54d8f8ec2706a6af59a9e';
const DAY = 86_400_000;

function ban(overrides: Partial<LedgerBan> = {}): LedgerBan {
  return {
    id: 'ban-1',
    playerId: 'player-1',
    createdAt: new Date(NOW.getTime() - DAY),
    revertedAt: null,
    context: { ban_length: '0' },
    steamId64: STEAM,
    eosId: EOS,
    ...overrides,
  };
}

describe('isBanInForce', () => {
  const created = new Date(NOW.getTime() - 2 * DAY);

  it('treats a permanent ban as in force', () => {
    expect(isBanInForce({ ban_length: '0' }, created, NOW.getTime())).toBe(true);
    expect(isBanInForce({ expires_at: null }, created, NOW.getTime())).toBe(true);
  });

  it('prefers the recorded expires_at over ban_length', () => {
    const future = new Date(NOW.getTime() + DAY).toISOString();
    const past = new Date(NOW.getTime() - DAY).toISOString();
    expect(isBanInForce({ expires_at: future, ban_length: '1d' }, created, NOW.getTime())).toBe(
      true,
    );
    expect(isBanInForce({ expires_at: past, ban_length: '0' }, created, NOW.getTime())).toBe(false);
  });

  it('derives the expiry from ban_length and created_at when expires_at is absent', () => {
    expect(isBanInForce({ ban_length: '1d' }, created, NOW.getTime())).toBe(false);
    expect(isBanInForce({ ban_length: '7d' }, created, NOW.getTime())).toBe(true);
  });

  it('counts an unparseable expires_at as in force', () => {
    expect(isBanInForce({ expires_at: 'tomorrow' }, created, NOW.getTime())).toBe(true);
  });
});

describe('findBanDrift', () => {
  it('does not report an in-force ban held by the remote list as missing its line, but still reports a file ban', () => {
    const listBan = ban({ context: { ban_length: '0', enforced_via: 'remote_list' } });
    const fileBan = ban({
      id: 'ban-2',
      playerId: 'player-2',
      steamId64: '76561198000000002',
      eosId: null,
      context: { ban_length: '0', enforced_via: 'bans_cfg' },
    });

    const findings = findBanDrift([listBan, fileBan], '// empty\n', NOW, true);

    expect(findings.map((finding) => finding.banId)).toEqual(['ban-2']);
  });

  it('reports an in-force remote-list ban as missing its line once the server stops pulling the list', () => {
    const listBan = ban({ context: { ban_length: '0', enforced_via: 'remote_list' } });

    const findings = findBanDrift([listBan], '// empty\n', NOW, false);

    expect(findings.map((finding) => finding.kind)).toEqual(['active_but_line_missing']);
  });

  it('reports a reverted ban whose EOS line is still in the file', () => {
    const cfg = `N/A Banned:${EOS}:0 //perma\n`;

    const findings = findBanDrift([ban({ revertedAt: NOW })], cfg, NOW, true);

    expect(findings).toEqual([
      {
        kind: 'reverted_but_line_present',
        banId: 'ban-1',
        playerId: 'player-1',
        ids: [STEAM, EOS],
        lines: [`N/A Banned:${EOS}:0 //perma`],
      },
    ]);
  });

  it('matches the id recorded in context.target, in either hex case', () => {
    const other = '0002d8c200e54d8f8ec2706a6af5aaaa';
    const cfg = `N/A Banned:${other.toUpperCase()}:0 //perma\n`;

    const findings = findBanDrift(
      [ban({ revertedAt: NOW, context: { ban_length: '0', target: other } })],
      cfg,
      NOW,
      true,
    );

    expect(findings.map((finding) => finding.kind)).toEqual(['reverted_but_line_present']);
  });

  it('ignores a reverted ban whose line has expired or is gone', () => {
    const expired = `Banned:${STEAM}:${NOW_UNIX - 10} //old\n`;
    expect(findBanDrift([ban({ revertedAt: NOW })], expired, NOW, true)).toEqual([]);
    expect(findBanDrift([ban({ revertedAt: NOW })], '// nothing\n', NOW, true)).toEqual([]);
  });

  it('reports a line that outlives a future expiry as present', () => {
    const cfg = `Banned:${STEAM}:${NOW_UNIX + 3600} //still running\n`;
    expect(findBanDrift([ban({ revertedAt: NOW })], cfg, NOW, true)).toHaveLength(1);
  });

  it('does not blame the reverted row while the player has an active ban that owns the line', () => {
    const cfg = `Banned:${STEAM}:0 //current\n`;
    const bans = [ban({ id: 'old', revertedAt: NOW }), ban({ id: 'new' })];
    expect(findBanDrift(bans, cfg, NOW, true)).toEqual([]);
  });

  it('reports a player reverted several times once', () => {
    const cfg = `Banned:${STEAM}:0 //left\n`;
    const bans = [ban({ id: 'a', revertedAt: NOW }), ban({ id: 'b', revertedAt: NOW })];
    expect(findBanDrift(bans, cfg, NOW, true).map((finding) => finding.banId)).toEqual(['a']);
  });

  it('reports an in-force active ban with no line, but not an expired one', () => {
    expect(findBanDrift([ban()], '// empty\n', NOW, true).map((finding) => finding.kind)).toEqual([
      'active_but_line_missing',
    ]);
    const expired = ban({
      context: { ban_length: '1d' },
      createdAt: new Date(NOW.getTime() - 3 * DAY),
    });
    expect(findBanDrift([expired], '// empty\n', NOW, true)).toEqual([]);
  });

  it('is quiet when the ledger and the file agree, with CRLF and the bare line form', () => {
    const cfg = `${EOS}:0 //bare\r\n// comment\r\n`;
    expect(findBanDrift([ban()], cfg, NOW, true)).toEqual([]);
  });
});
