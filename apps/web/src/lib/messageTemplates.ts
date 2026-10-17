export const MESSAGE_TEMPLATE_CATEGORIES = ['warn', 'info', 'vip', 'other'] as const;
export type MessageTemplateCategory = (typeof MESSAGE_TEMPLATE_CATEGORIES)[number];

export const MESSAGE_TEMPLATE_LOCALES = ['en', 'ru'] as const;
export type MessageTemplateLocale = (typeof MESSAGE_TEMPLATE_LOCALES)[number];

export const MESSAGE_BODY_MAX = 512;

export interface MessageTemplate {
  id: string;
  title: string;
  body: string;
  category: MessageTemplateCategory;
  locale: MessageTemplateLocale;
  sort_order: number;
  is_enabled: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TokenContext {
  player?: string;
  server?: string;
}

export function substituteTokens(body: string, context: TokenContext): string {
  return body
    .replace(/\{player\}/g, () => context.player ?? '{player}')
    .replace(/\{server\}/g, () => context.server ?? '{server}');
}

/**
 * Приводит текст шаблона к одной строке: RCON-воркер отвергает команду с
 * `\r`, `\n` или `\0`, поэтому многострочная заготовка не должна попасть в
 * поле отправки как есть. Перевод строки вместе с окружающими пробелами
 * становится одним пробелом.
 */
export function toSingleLine(text: string): string {
  return text.replace(/\s*[\r\n\0]+\s*/g, ' ');
}

/**
 * Keeps the templates whose tokens the caller can fill in: a `{player}` template needs
 * `context.player`, a `{server}` one needs `context.server`. Offering anything else would
 * put the token into the outgoing text as written.
 */
export function resolvableTemplates(
  templates: MessageTemplate[],
  context: TokenContext,
): MessageTemplate[] {
  return templates.filter(
    (template) =>
      (context.player !== undefined || !template.body.includes('{player}')) &&
      (context.server !== undefined || !template.body.includes('{server}')),
  );
}

export function pickableTemplates(templates: MessageTemplate[]): MessageTemplate[] {
  return templates
    .filter((template) => template.is_enabled)
    .sort((a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title));
}

export const CATEGORY_LABELS: Record<MessageTemplateCategory, string> = {
  warn: 'Предупреждение',
  info: 'Информация',
  vip: 'VIP',
  other: 'Прочее',
};

export const LOCALE_LABELS: Record<MessageTemplateLocale, string> = {
  en: 'EN',
  ru: 'RU',
};
