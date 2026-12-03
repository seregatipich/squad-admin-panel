import {
  isRoleColorHex,
  isRoleColorPaletteName,
  type RoleColor,
  type RoleColorName,
} from '@squad/shared-config/role-colors';

/*
 * Палитровое имя роли указывает на категориальный токен `--color-role-<name>` (спека редизайна
 * §1.10): тона одной светлоты, отдельные от good/warn/crit, со своими значениями в светлой теме.
 * Имена хранятся в базе, миграции нет. Набор задан целиком: `bg-role-${color}` сканер Tailwind 4
 * в рантайме не увидит.
 */
const CLASS_MAP: Record<RoleColorName, string> = {
  red: 'bg-role-red',
  rose: 'bg-role-rose',
  pink: 'bg-role-pink',
  fuchsia: 'bg-role-fuchsia',
  purple: 'bg-role-purple',
  violet: 'bg-role-violet',
  indigo: 'bg-role-indigo',
  blue: 'bg-role-blue',
  sky: 'bg-role-sky',
  cyan: 'bg-role-cyan',
  teal: 'bg-role-teal',
  emerald: 'bg-role-emerald',
  green: 'bg-role-green',
  lime: 'bg-role-lime',
  amber: 'bg-role-amber',
  neutral: 'bg-role-neutral',
};

export function RoleColorDot({
  color,
  size = 'md',
}: {
  color: RoleColor | string;
  size?: 'sm' | 'md';
}) {
  const dim = size === 'sm' ? 'h-2 w-2' : 'h-2.5 w-2.5';
  if (typeof color === 'string' && isRoleColorHex(color)) {
    return (
      <span
        aria-hidden
        className={`inline-block rounded-full ${dim}`}
        style={{ backgroundColor: color }}
      />
    );
  }
  const cls = isRoleColorPaletteName(color) ? CLASS_MAP[color] : 'bg-role-neutral';
  return <span aria-hidden className={`inline-block rounded-full ${dim} ${cls}`} />;
}
