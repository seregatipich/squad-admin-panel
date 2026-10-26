/**
 * Russian labels for `moderation_actions.action_type`, shared by the player
 * card and the teamkill browser so a machine code never reaches the
 * Russian-only UI.
 */

/**
 * `moderation_actions.action_type` is free text with no CHECK constraint —
 * these are the values actually written today (the panel's own warn/kick/ban/
 * unban, plus the banname, external-ban and clan-guard workers). Anything else
 * falls through to the raw value rather than being hidden behind a placeholder.
 */
const ACTION_LABELS: Record<string, string> = {
  warn: 'Предупреждение',
  kick: 'Кик',
  ban: 'Бан',
  unban: 'Разбан',
  name_ban: 'Бан ника',
  ip_ban: 'Бан IP',
  name_kick: 'Кик за ник',
  ip_kick: 'Кик по IP',
  external_ban_kick: 'Кик по внешнему бану',
  'external_ban.local_ban': 'Локальный бан по внешнему',
  clan_tag_protection: 'Защита клан-тега',
};

export function moderationActionLabel(actionType: string): string {
  return ACTION_LABELS[actionType] ?? actionType;
}
