import { describe, expect, it } from 'vitest';
import {
  externalMediaUrl,
  mediaLinkInput,
  mediaTimecodeInput,
  mediaTimecodeUpdateInput,
  publicUploadTimecodes,
} from '../src/media.js';

describe('externalMediaUrl', () => {
  it('accepts http and https URLs', () => {
    expect(externalMediaUrl.safeParse('https://clips.example.com/a').success).toBe(true);
    expect(externalMediaUrl.safeParse('http://clips.example.com/a').success).toBe(true);
  });

  it.each(['javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', 'not-a-url'])(
    'rejects %s without throwing',
    (value) => {
      expect(externalMediaUrl.safeParse(value).success).toBe(false);
    },
  );

  it('is the external_url schema of mediaLinkInput', () => {
    expect(mediaLinkInput.safeParse({ external_url: 'javascript:alert(1)' }).success).toBe(false);
  });
});

describe('mediaTimecodeInput', () => {
  it.each([0, 1, 12.5, 0.1, 1.1, 2.3, 86_400])('accepts the offset %s', (offset) => {
    expect(mediaTimecodeInput.safeParse({ offset_seconds: offset, note: 'x' }).success).toBe(true);
  });

  it.each([-0.1, 1.25, 0.05, 86_400.1, Number.NaN])('rejects the offset %s', (offset) => {
    expect(mediaTimecodeInput.safeParse({ offset_seconds: offset, note: 'x' }).success).toBe(false);
  });

  it('trims the note and bounds it to 1..200 characters', () => {
    expect(mediaTimecodeInput.parse({ offset_seconds: 1, note: '  a  ' }).note).toBe('a');
    expect(mediaTimecodeInput.safeParse({ offset_seconds: 1, note: '   ' }).success).toBe(false);
    expect(mediaTimecodeInput.safeParse({ offset_seconds: 1, note: 'я'.repeat(200) }).success).toBe(
      true,
    );
    expect(mediaTimecodeInput.safeParse({ offset_seconds: 1, note: 'я'.repeat(201) }).success).toBe(
      false,
    );
  });
});

describe('mediaTimecodeUpdateInput', () => {
  it('needs at least one field', () => {
    expect(mediaTimecodeUpdateInput.safeParse({}).success).toBe(false);
    expect(mediaTimecodeUpdateInput.safeParse({ note: 'x' }).success).toBe(true);
    expect(mediaTimecodeUpdateInput.safeParse({ offset_seconds: 3 }).success).toBe(true);
  });
});

describe('publicUploadTimecodes', () => {
  it('allows at most 50 entries', () => {
    const entries = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ offset_seconds: i, note: 'x' }));
    expect(publicUploadTimecodes.safeParse(entries(50)).success).toBe(true);
    expect(publicUploadTimecodes.safeParse(entries(51)).success).toBe(false);
  });
});
