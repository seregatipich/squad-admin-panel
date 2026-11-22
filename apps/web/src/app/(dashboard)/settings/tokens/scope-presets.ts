/**
 * Пресеты скоупов API-токена (§2.G, утверждены в §4b.4). Пресет только ставит галочки:
 * токен по-прежнему не получит скоуп, которого нет у создателя (`invalid_scopes`), поэтому
 * недоступные ключи пресета пропускаются и считаются отдельно.
 */
export type ScopePresetId = 'read' | 'moderation' | 'federation' | 'full';

const READ_ONLY = [
  'server:view',
  'config:view',
  'player:view',
  'ban_source:view',
  'banlist:read',
  'admin_group:view',
  'whitelist:view',
  'host:view',
  'host:metrics',
  'audit:view',
  'events:view',
  'combat:view',
  'user:view',
  'role:view',
  'trigger:view',
] as const;

const MODERATION_EXTRA = [
  'server:message',
  'server:squad_actions',
  'player:set_flags',
  'mod:warn',
  'mod:kick',
  'mod:ban_temp',
  'mod:ban_perm',
  'mod:unban',
] as const;

export interface ScopePreset {
  id: ScopePresetId;
  label: string;
  hint: string;
  /** `null` — все ключи, которые есть у создателя («Полный доступ»). */
  keys: readonly string[] | null;
}

export const SCOPE_PRESETS: readonly ScopePreset[] = [
  {
    id: 'read',
    label: 'Только чтение',
    hint: 'Просмотр серверов, игроков, журналов',
    keys: READ_ONLY,
  },
  {
    id: 'moderation',
    label: 'Модерация',
    hint: 'Чтение + сообщения, предупреждения, кики и баны',
    keys: [...READ_ONLY, ...MODERATION_EXTRA],
  },
  {
    id: 'federation',
    label: 'Федерация банов',
    hint: 'Для соседних кластеров: банлист и источники',
    keys: ['banlist:read', 'ban_source:view'],
  },
  { id: 'full', label: 'Полный доступ', hint: 'Все ваши права, включая опасные', keys: null },
];

/**
 * Галочки пресета для создателя с правами `held`.
 *
 * @returns `scopes` — что отметить; `skipped` — сколько ключей пресета у создателя нет.
 */
export function applyScopePreset(
  preset: ScopePreset,
  held: readonly string[],
): { scopes: Set<string>; skipped: number } {
  if (preset.keys === null) return { scopes: new Set(held), skipped: 0 };
  const have = new Set(held);
  const scopes = new Set(preset.keys.filter((key) => have.has(key)));
  return { scopes, skipped: preset.keys.length - scopes.size };
}
