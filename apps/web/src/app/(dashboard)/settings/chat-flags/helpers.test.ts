import { describe, expect, it } from 'vitest';
import type { ChatFlagView } from '@/lib/data/chat-flags';
import { EMPTY_DRAFT, filterRules, validateDraft } from './helpers';

const rule = (id: number, pattern: string, enabled: boolean): ChatFlagView => ({
  id,
  kind: 'word',
  pattern,
  lang: 'all',
  enabled,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
});

describe('validateDraft', () => {
  it('trims the pattern and keeps the other fields', () => {
    expect(validateDraft({ ...EMPTY_DRAFT, pattern: '  плохо ' })).toEqual({
      ok: true,
      body: { pattern: 'плохо', kind: 'word', lang: 'all', enabled: true },
    });
  });

  it('refuses an empty, multi-line, too long or non-compiling pattern', () => {
    for (const bad of [
      { ...EMPTY_DRAFT, pattern: ' ' },
      { ...EMPTY_DRAFT, pattern: 'a\nb' },
      { ...EMPTY_DRAFT, pattern: 'x'.repeat(201) },
      { ...EMPTY_DRAFT, pattern: '(', kind: 'regex' as const },
    ]) {
      expect(validateDraft(bad)).toMatchObject({ ok: false });
    }
    expect(validateDraft({ ...EMPTY_DRAFT, pattern: '^a+$', kind: 'regex' })).toMatchObject({
      ok: true,
    });
  });
});

describe('filterRules', () => {
  const rules = [rule(1, 'Бан', true), rule(2, 'spam', false)];
  it('filters by text without regard to case and by state', () => {
    expect(filterRules(rules, 'бАН', 'all').map((r) => r.id)).toEqual([1]);
    expect(filterRules(rules, '', 'off').map((r) => r.id)).toEqual([2]);
    expect(filterRules(rules, '', 'all')).toHaveLength(2);
  });
});
