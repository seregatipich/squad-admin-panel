import {
  type ChatFlagView,
  FLAG_PATTERN_MAX,
  type FlagKind,
  type FlagLang,
} from '@/lib/data/chat-flags';

export const KIND_LABELS: Record<FlagKind, string> = {
  word: 'Слово',
  regex: 'Регулярное выражение',
};
export const LANG_LABELS: Record<FlagLang, string> = {
  all: 'Любой язык',
  ru: 'Кириллица',
  en: 'Латиница',
};

export interface RuleDraft {
  pattern: string;
  kind: FlagKind;
  lang: FlagLang;
  enabled: boolean;
}

export const EMPTY_DRAFT: RuleDraft = { pattern: '', kind: 'word', lang: 'all', enabled: true };

export function draftFromRule(rule: ChatFlagView): RuleDraft {
  return { pattern: rule.pattern, kind: rule.kind, lang: rule.lang, enabled: rule.enabled };
}

/** The body for the draft, or the first problem in Russian. The backend also compiles a regex. */
export function validateDraft(
  draft: RuleDraft,
): { ok: true; body: RuleDraft } | { ok: false; error: string } {
  const pattern = draft.pattern.trim();
  if (!pattern || [...pattern].length > FLAG_PATTERN_MAX || /[\r\n]/.test(draft.pattern)) {
    return { ok: false, error: `Паттерн — одна строка от 1 до ${FLAG_PATTERN_MAX} символов.` };
  }
  if (draft.kind === 'regex') {
    try {
      new RegExp(pattern);
    } catch {
      return { ok: false, error: 'Регулярное выражение не компилируется.' };
    }
  }
  return { ok: true, body: { ...draft, pattern } };
}

export type StatusFilter = 'all' | 'on' | 'off';

export function filterRules(
  rules: readonly ChatFlagView[],
  query: string,
  status: StatusFilter,
): ChatFlagView[] {
  const needle = query.trim().toLocaleLowerCase('ru');
  return rules.filter(
    (rule) =>
      (status === 'all' || rule.enabled === (status === 'on')) &&
      (!needle || rule.pattern.toLocaleLowerCase('ru').includes(needle)),
  );
}

export const CHAT_FLAG_ERRORS: Record<string, string> = {
  job_running: 'Переиндексация уже выполняется — дождитесь её завершения.',
  not_found: 'Правило не найдено — возможно, его уже удалили.',
};
