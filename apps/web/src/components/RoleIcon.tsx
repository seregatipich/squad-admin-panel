import { roleColorToHex } from '@squad/shared-config/role-colors';
import type { ComponentType } from 'react';
import { BookIcon, CameraIcon, type IconProps, StarIcon } from '@/components/ui/icons';

/*
 * Отдельный глиф остаётся только у немногих ролей: у VIP и приоритета очереди
 * — звезда, у оператора — камера, у стажёра — книга. У владельца, админа и
 * модератора иконки нет намеренно: их видно по цвету имени, который
 * выбирается при создании роли в RBAC. Роль без глифа возвращает null —
 * место под иконку не занимается.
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
 * Цвет роли в читаемый текст: оттенок из RBAC светлеет на 35% белого — тёмные
 * сохранённые цвета («#8B008B») на фоне панели почти не видны — плюс мягкое
 * свечение того же оттенка, чтобы роль сразу бросалась в глаза («неон»).
 * Имена палитры (`red`, `amber`) и hex (`#…`) обрабатываются одинаково через
 * `roleColorToHex`.
 */
export function roleTextColor(color: string): { color: string; textShadow: string } {
  const hex = roleColorToHex(color);
  return {
    color: `color-mix(in srgb, ${hex} 65%, white)`,
    textShadow: `0 0 10px color-mix(in srgb, ${hex} 55%, transparent)`,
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
  const hex = roleColorToHex(color);
  return (
    <span
      title={name}
      className="inline-flex shrink-0"
      style={{ color: `color-mix(in srgb, ${hex} 65%, white)` }}
    >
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
