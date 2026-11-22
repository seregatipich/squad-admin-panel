import { isRoleColorHex, isRoleColorPaletteName } from '@squad/shared-config/role-colors';
import type { CSSProperties } from 'react';

/**
 * Цвет роли для бейджа: палитровое имя — категориальные токены `--color-role-<name>` и
 * `-ink` (спека редизайна §1.10), свой HEX — он сам (текст из него выводит `.role-badge`),
 * всё прочее — нейтральный тон.
 */
function roleVars(color: string): CSSProperties {
  if (isRoleColorHex(color)) return { '--role': color } as CSSProperties;
  const name = isRoleColorPaletteName(color) ? color : 'neutral';
  return {
    '--role': `var(--color-role-${name})`,
    '--role-ink': `var(--color-role-${name}-ink)`,
  } as CSSProperties;
}

/**
 * Бейдж роли (спека редизайна §1.10): 20px, радиус 3px, 11px; заливка 16% и рамка 35% цвета
 * роли, точка 6px цветом роли, текст — текстовым тоном роли. Цвет роли в базе не меняется:
 * палитровые имена идут через токены, свой HEX работает как раньше.
 *
 * @param name Название роли.
 * @param color Цвет роли из RBAC: имя палитры или `#RRGGBB`.
 */
export function RoleBadge({ name, color }: { name: string; color: string }) {
  return (
    <span
      data-slot="role-badge"
      className="role-badge inline-flex h-5 max-w-full shrink-0 items-center gap-1.5 rounded-[3px] px-1.5 text-[11px] leading-none whitespace-nowrap"
      style={roleVars(color)}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-(--role)" />
      <span className="truncate">{name}</span>
    </span>
  );
}
