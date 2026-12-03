/** Какие быстрые действия доступны обладателю этих `mod:*` ключей. */
export function quickAbilities(permissions: readonly string[]) {
  return {
    warn: permissions.includes('mod:warn'),
    kick: permissions.includes('mod:kick'),
    ban: permissions.includes('mod:ban_temp') || permissions.includes('mod:ban_perm'),
  };
}

/** Hint on kick, warn and ban for the operator's own row (the backend answers `403 insufficient_rank`). */
export const SELF_ACTION_HINT = 'Нельзя применить к себе';
