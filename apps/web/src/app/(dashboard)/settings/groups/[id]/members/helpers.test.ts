import { describe, expect, it } from 'vitest';
import { describeBulk, parseImport } from './helpers';

const STEAM = '76561198000000001';
const EOS = 'a'.repeat(32);

describe('parseImport', () => {
  it('reads one id per line', () => {
    expect(parseImport(`${STEAM}\r\n\n${EOS}\n`)).toEqual({
      ok: true,
      members: [{ steam_id: STEAM }, { eos_id: EOS }],
    });
  });

  it('reads the export format and a bare array', () => {
    const record = { steam_id: STEAM, comment: 'c' };
    expect(parseImport(JSON.stringify({ role_id: 1, members: [record] }))).toEqual({
      ok: true,
      members: [record],
    });
    expect(parseImport(JSON.stringify([record]))).toEqual({ ok: true, members: [record] });
  });

  it('refuses junk, empty and oversized input', () => {
    for (const bad of ['', '{oops', '{"a":1}', '[1]', 'nickname', '[]']) {
      expect(parseImport(bad)).toMatchObject({ ok: false });
    }
    const many = Array.from({ length: 501 }, () => STEAM).join('\n');
    expect(parseImport(many)).toMatchObject({ ok: false });
    const max = Array.from({ length: 500 }, () => STEAM).join('\n');
    expect(parseImport(max)).toMatchObject({ ok: true });
  });
});

describe('describeBulk', () => {
  it('states the count and the first skipped reasons in Russian', () => {
    expect(describeBulk({ applied: 3, skipped: [] }, 'Назначено')).toBe('Назначено: 3.');
    expect(
      describeBulk(
        {
          applied: 1,
          skipped: [
            { item: 4, code: 'already_assigned' },
            { item: 5, code: 'zzz' },
          ],
        },
        'Назначено',
      ),
    ).toBe('Назначено: 1. Пропущено 2: 4 — уже назначена; 5 — zzz.');
  });
});
