import { fc, test } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import { removeBanLines } from '../../src/lib/bans-cfg.js';

/**
 * Issue #200: the line surgery behind the unban must never touch a line it was not asked to
 * remove, whatever the file looks like. The oracle is independent of the grammar: every generated
 * ban line carries the id it was built from, so the expected result is a plain filter over the
 * generated lines.
 */

const STEAM_IDS = ['76561198000000001', '76561198000000002', '76561198000000003'];
const EOS_IDS = [
  '00020a1d4c3b4e5f8a9b0c1d2e3f4a5b',
  '0002ffeeddccbbaa99887766554433cc',
  '000200000000000000000000000000ab',
];
const ALL_IDS = [...STEAM_IDS, ...EOS_IDS];

interface GeneratedLine {
  /** The line exactly as it appears in the file. */
  text: string;
  /** The id of the ban the line carries, lower-cased; `null` for blank, comment and junk lines. */
  id: string | null;
}

// An admin name is written as typed, so it may hold a `//` (a URL clan tag); the game always writes
// `Banned:` after it. Without the token a `//` in front of the id starts the comment.
const lineForm = fc
  .record({
    prefix: fc.constantFrom(
      '',
      'N/A ',
      'Admin ',
      '[Mod] ',
      'Tim//Admin ',
      '[https://clan.example] ',
    ),
    banned: fc.constantFrom('', 'Banned:'),
  })
  .filter(({ prefix, banned }) => banned === 'Banned:' || !prefix.includes('//'));

const banLine: fc.Arbitrary<GeneratedLine> = fc
  .record({
    form: lineForm,
    id: fc.constantFrom(...ALL_IDS),
    upperCase: fc.boolean(),
    expiry: fc.constantFrom('0', '1791136110'),
    comment: fc.constantFrom(
      '',
      ' //cheat',
      ' // spaced reason',
      ' // alt of 76561198000000002:5',
      ' //0002ffeeddccbbaa99887766554433cc:0 evading',
    ),
  })
  .map(({ form, id, upperCase, expiry, comment }) => {
    const written = upperCase ? id.toUpperCase() : id;
    return {
      text: `${form.prefix}${form.banned}${written}:${expiry}${comment}`,
      id,
    };
  });

const fillerLine: fc.Arbitrary<GeneratedLine> = fc
  .constantFrom(
    '',
    '// a comment',
    '#hash',
    'Banned:notanid:0 //junk',
    'Banned:junk // 76561198000000001:5',
    'plain text',
  )
  .map((text) => ({ text, id: null }));

const fileLines = fc.array(fc.oneof({ weight: 3, arbitrary: banLine }, fillerLine), {
  maxLength: 20,
});
const targets = fc.subarray(ALL_IDS);
const lineEnding = fc.constantFrom('\n' as const, '\r\n' as const);

/** Joins lines the way the game writes the file; a final newline ends the last line. */
function render(lines: readonly GeneratedLine[], eol: string, finalNewline: boolean): string {
  const body = lines.map((line) => line.text).join(eol);
  return finalNewline && lines.length > 0 ? `${body}${eol}` : body;
}

describe('removeBanLines properties', () => {
  test.prop([fileLines, targets, lineEnding, fc.boolean()])(
    'removes exactly the lines of the requested ids and keeps every other byte',
    (lines, wanted, eol, finalNewline) => {
      const content = render(lines, eol, finalNewline);

      const result = removeBanLines(content, wanted);

      const isRemoved = (line: GeneratedLine) => line.id !== null && wanted.includes(line.id);
      const expectedRemoved = lines.filter(isRemoved).map((line) => line.text);
      const keptTexts = lines.filter((line) => !isRemoved(line)).map((line) => line.text);
      // A final newline leaves an empty last element after the split, which is kept like any blank line.
      const trailing = finalNewline && lines.length > 0 ? [''] : [];
      expect(result.removed).toEqual(expectedRemoved);
      expect(result.content).toBe([...keptTexts, ...trailing].join(eol));
    },
  );

  test.prop([fileLines, targets, lineEnding, fc.boolean()])(
    'is idempotent: a second removal of the same ids finds nothing',
    (lines, wanted, eol, finalNewline) => {
      const once = removeBanLines(render(lines, eol, finalNewline), wanted);

      const twice = removeBanLines(once.content, wanted);

      expect(twice.removed).toEqual([]);
      expect(twice.content).toBe(once.content);
    },
  );

  test.prop([fileLines, lineEnding, fc.boolean()])(
    'returns the file byte for byte when no ban line belongs to the requested id',
    (lines, eol, finalNewline) => {
      const content = render(lines, eol, finalNewline);

      const result = removeBanLines(content, ['76561198999999999']);

      expect(result.removed).toEqual([]);
      expect(result.content).toBe(content);
    },
  );

  test.prop([fileLines, targets, fc.boolean()])(
    'keeps CRLF files CRLF only, with no bare line feed introduced',
    (lines, wanted, finalNewline) => {
      const result = removeBanLines(render(lines, '\r\n', finalNewline), wanted);

      expect(result.content.replace(/\r\n/g, '')).not.toContain('\n');
    },
  );
});
