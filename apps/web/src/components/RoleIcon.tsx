import { isRoleColorPaletteName, roleColorToHex } from '@squad/shared-config/role-colors';
import type { ComponentType } from 'react';
import { BookIcon, CameraIcon, type IconProps, StarIcon } from '@/components/ui/icons';

/*
 * Отдельный глиф только у немногих ролей (звезда — VIP и приоритет очереди, камера —
 * оператор, книга — стажёр); у остальных иконки нет, и роль без глифа возвращает null.
 */
const BY_KEYWORD: ReadonlyArray<readonly [RegExp, ComponentType<IconProps>]> = [
  [/vip|queue|priorit|очеред|приоритет/i, StarIcon],
  [/camera|оператор|камер/i, CameraIcon],
  [/intern|стаж/i, BookIcon],
];

function glyphFor(roleName: string): ComponentType<IconProps> | null {
  for (const [pattern, glyph] of BY_KEYWORD) {
    if (pattern.test(roleName)) return glyph;
  }
  return null;
}

/**
 * Цвет роли в читаемый текст. Имя палитры (`red`, `amber`) берёт текстовый тон категориального
 * токена `--color-role-<name>-ink` (спека редизайна §1.10: та же светлота в обеих темах, AA на
 * всех поверхностях). Свой hex (`#…`) светлеет белым — тёмные сохранённые цвета («#8B008B») на
 * фоне панели остаются различимыми.
 */
export function roleTextColor(color: string): { color: string } {
  if (isRoleColorPaletteName(color)) return { color: `var(--color-role-${color}-ink)` };
  const hex = roleColorToHex(color);
  return {
    color: `color-mix(in srgb, ${hex} 65%, white)`,
  };
}

export function RoleIcon({
  name,
  color,
  className = 'size-3.5',
}: {
  name: string;
  color: string;
  className?: string;
}) {
  const Glyph = glyphFor(name);
  if (!Glyph) return null;
  return (
    <span title={name} className="inline-flex shrink-0" style={roleTextColor(color)}>
      <Glyph className={className} />
    </span>
  );
}

/** Имя роли, подсвеченное её цветом из настроек RBAC. */
export function RoleName({
  name,
  color,
  className,
}: {
  name: string;
  color: string;
  className?: string;
}) {
  return (
    <span className={className} style={roleTextColor(color)}>
      {name}
    </span>
  );
}
