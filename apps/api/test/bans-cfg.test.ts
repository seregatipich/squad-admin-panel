import { describe, expect, it } from 'vitest';
import { removeBanLines } from '../src/lib/bans-cfg.js';

describe('removeBanLines', () => {
  it('removes only lines whose steamId matches, preserving comments and blank lines', () => {
    const content = [
      'Banned:76561198000000001:0 // aimbot',
      '',
      '// a plain comment line',
      'Banned:76561198000000002:0 // wallhack',
      '',
    ].join('\n');

    const result = removeBanLines(content, '76561198000000001');

    expect(result.removed).toEqual(['Banned:76561198000000001:0 // aimbot']);
    expect(result.content).toBe(
      ['', '// a plain comment line', 'Banned:76561198000000002:0 // wallhack', ''].join('\n'),
    );
    expect(result.eol).toBe('\n');
  });

  it('preserves CRLF line endings byte-for-byte', () => {
    const content = [
      'Banned:76561198000000001:0 // aimbot',
      'Banned:76561198000000002:0 // wallhack',
      '',
    ].join('\r\n');

    const result = removeBanLines(content, '76561198000000001');

    expect(result.eol).toBe('\r\n');
    expect(result.content).toBe(['Banned:76561198000000002:0 // wallhack', ''].join('\r\n'));
    expect(result.removed).toEqual(['Banned:76561198000000001:0 // aimbot']);
  });

  it('returns an empty removed list when the player has no ban line', () => {
    const content = ['Banned:76561198000000002:0 // wallhack', ''].join('\n');

    const result = removeBanLines(content, '76561198000000001');

    expect(result.removed).toEqual([]);
    expect(result.content).toBe(content);
  });

  it('removes every matching line when the player was banned more than once', () => {
    const content = [
      'Banned:76561198000000001:0 // first ban',
      'Banned:76561198000000002:0 // unrelated',
      'Banned:76561198000000001:1700000000 // second ban',
      '',
    ].join('\n');

    const result = removeBanLines(content, '76561198000000001');

    expect(result.removed).toEqual([
      'Banned:76561198000000001:0 // first ban',
      'Banned:76561198000000001:1700000000 // second ban',
    ]);
    expect(result.content).toBe(['Banned:76561198000000002:0 // unrelated', ''].join('\n'));
  });

  it('keeps a line whose steamId shares a prefix with the target', () => {
    const content = [
      'Banned:76561198000000001:0 // target',
      'Banned:765611980000000012:0 // prefix-sharing but different length',
      '',
    ].join('\n');

    const result = removeBanLines(content, '76561198000000001');

    expect(result.removed).toEqual(['Banned:76561198000000001:0 // target']);
    expect(result.content).toBe(
      ['Banned:765611980000000012:0 // prefix-sharing but different length', ''].join('\n'),
    );
  });
});

describe('removeBanLines for EOS ids', () => {
  const eos = '0002d8c200e54d8f8ec2706a6af59a9e';
  const steam = '76561198000000001';

  it.each([
    ['game-written line with an N/A name', `N/A Banned:${eos}:1791136110 //test`],
    ['line with a player name prefix', `SomeName Banned:${eos}:1791136110 //spam`],
    ['permanent ban', `N/A Banned:${eos}:0 //perma`],
    ['no prefix and no comment', `Banned:${eos}:1791136110`],
    ['bare EOS form from a hand edit', `${eos}:1791136110 //bare`],
    ['upper-case EOS id written by another tool', `Banned:${eos.toUpperCase()}:0 // other tool`],
  ])('removes the EOS line: %s', (_label, line) => {
    const content = ['// header', line, `Banned:${steam}:0 // other player`, ''].join('\n');

    const result = removeBanLines(content, eos);

    expect(result.removed).toEqual([line]);
    expect(result.content).toBe(['// header', `Banned:${steam}:0 // other player`, ''].join('\n'));
  });

  it('removes both the SteamID64 line and the EOS line of one player in a single pass', () => {
    const content = [
      `Banned:${steam}:0 // a`,
      `N/A Banned:${eos}:1791136110 //b`,
      'Banned:x:0',
    ].join('\r\n');

    const result = removeBanLines(content, [steam, eos]);

    expect(result.removed).toHaveLength(2);
    expect(result.content).toBe('Banned:x:0');
    expect(result.eol).toBe('\r\n');
  });

  it('keeps another player whose EOS id merely starts with the same characters', () => {
    const other = `${eos.slice(0, 30)}ff`;
    const line = `N/A Banned:${other}:0 //other`;

    const result = removeBanLines(line, eos);

    expect(result.removed).toEqual([]);
    expect(result.content).toBe(line);
  });
});

describe('removeBanLines for the bare Steam form and commented lines', () => {
  const steam = '76561198000000001';

  it('removes the bare <id>:<unix> form', () => {
    const result = removeBanLines(
      `${steam}:1791136110 //bare\nBanned:76561198000000002:0\n`,
      steam,
    );

    expect(result.removed).toEqual([`${steam}:1791136110 //bare`]);
    expect(result.content).toBe('Banned:76561198000000002:0\n');
  });

  it('removes the line of an admin whose name holds a `//`, leaving the reason of another line alone', () => {
    const named = `Tim//Admin [SteamID 76561198000000009] Banned:${steam}:0 //cheat`;
    const reasoned = `Banned:76561198000000002:0 //alt of ${steam}:5`;

    const result = removeBanLines(`${named}\n${reasoned}\n`, steam);

    expect(result.removed).toEqual([named]);
    expect(result.content).toBe(`${reasoned}\n`);
  });

  it('keeps a commented-out ban line', () => {
    const content = `// Banned:${steam}:0 // disabled\n`;

    const result = removeBanLines(content, steam);

    expect(result.removed).toEqual([]);
    expect(result.content).toBe(content);
  });
});
