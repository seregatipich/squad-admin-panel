/** Какие быстрые действия доступны обладателю этих `mod:*` ключей. */
export function quickAbilities(permissions: readonly string[]) {
  return {
    warn: permissions.includes('mod:warn'),
    kick: permissions.includes('mod:kick'),
    ban: permissions.includes('mod:ban_temp') || permissions.includes('mod:ban_perm'),
  };
}
