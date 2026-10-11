import { ru, type TranslationKey } from './dictionaries/ru';

export type { TranslationKey } from './dictionaries/ru';

/** Values interpolated into a translated string via `{token}` placeholders. */
export type TranslationParams = Record<string, string | number>;

/**
 * A translation function: resolves a {@link TranslationKey} to its Russian
 * string, substituting any `{token}` placeholders from `params`.
 */
export type Translator = (key: TranslationKey, params?: TranslationParams) => string;

/**
 * Replaces every `{token}` in `template` with the matching value from
 * `params`. Placeholders with no matching param are left untouched, so a
 * missing value is visible rather than silently dropped.
 */
export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, token: string) => {
    const value = params[token];
    return value === undefined ? match : String(value);
  });
}

/** The panel's only translator: the Russian dictionary is the sole dictionary. */
export const t: Translator = (key, params) => interpolate(ru[key], params);
