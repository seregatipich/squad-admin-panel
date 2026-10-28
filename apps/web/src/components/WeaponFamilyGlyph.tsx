import type { ReactNode } from 'react';
import type { WeaponFamily } from '@/lib/weapon-families';

/**
 * Russian tooltip of each glyph. It says the picture is a kind of weapon, so
 * nobody reads a generic silhouette as the icon of the exact weapon.
 */
const FAMILY_LABEL_RU: Record<WeaponFamily, string> = {
  rifle: 'Общий значок: винтовка',
  smg: 'Общий значок: пистолет-пулемёт',
  'machine-gun': 'Общий значок: пулемёт',
  sniper: 'Общий значок: снайперская винтовка',
  launcher: 'Общий значок: гранатомёт или ракета',
  grenade: 'Общий значок: граната',
  artillery: 'Общий значок: миномёт или артиллерия',
  'vehicle-gun': 'Общий значок: оружие техники',
  melee: 'Общий значок: нож или штык',
  bullet: 'Пуля: из какого оружия, по логу не определить',
  bleedout: 'Кровотечение: ранение в логе не найдено',
  wreck: 'Взрыв или пожар техники',
  obstacle: 'Заграждение',
  fire: 'Огонь',
};

/**
 * Original silhouettes on a 64x32 canvas (the 2:1 shape of the weapon icons),
 * drawn for this project as flat shapes: no part of them is taken from the game
 * or from the icon archive. The cause glyphs (bleed-out, bullet, wreck, obstacle,
 * fire) stand for what the log names instead of a weapon.
 */
const FAMILY_SHAPES: Record<WeaponFamily, ReactNode> = {
  rifle: (
    <>
      <path d="M3 12.5 14 13v7L3 24z" />
      <rect x="14" y="12" width="24" height="7" rx="1" />
      <rect x="24" y="9" width="9" height="3" rx="1" />
      <rect x="38" y="13.5" width="20" height="3" />
      <rect x="58" y="14" width="4" height="2" />
      <path d="M22 19h7l-2 9h-7z" />
      <path d="M15 19h4l-2 7h-4z" />
    </>
  ),
  smg: (
    <>
      <rect x="4" y="13" width="12" height="2.5" />
      <rect x="15" y="11" width="26" height="8" rx="1" />
      <rect x="41" y="13" width="13" height="3.5" />
      <rect x="54" y="13.5" width="4" height="2.5" />
      <rect x="25" y="19" width="5" height="11" />
      <path d="M17 19h5l-1.5 7h-4z" />
    </>
  ),
  'machine-gun': (
    <>
      <path d="M3 12 13 12.5v8L3 24z" />
      <rect x="13" y="11" width="24" height="9" rx="1" />
      <rect x="37" y="12.5" width="23" height="4" />
      <rect x="60" y="12" width="3" height="5" />
      <rect x="22" y="20" width="10" height="8" rx="1" />
      <path d="M46 16.5 40 28m6-11.5 6 11.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <rect x="20" y="8" width="8" height="3" />
    </>
  ),
  sniper: (
    <>
      <path d="M2 13 14 13.5v6L2 24z" />
      <rect x="14" y="13" width="20" height="6" rx="1" />
      <rect x="34" y="14.5" width="26" height="2.5" />
      <rect x="60" y="14" width="3" height="3.5" />
      <rect x="19" y="6.5" width="16" height="4" rx="2" />
      <rect x="23" y="10.5" width="2" height="2.5" />
      <rect x="30" y="10.5" width="2" height="2.5" />
      <path d="M17 19h4l-1.5 6h-4z" />
    </>
  ),
  launcher: (
    <>
      <rect x="5" y="11" width="46" height="8" rx="1" />
      <path d="M51 9.5h8l3-2v15l-3-2h-8z" />
      <path d="M1 10h6v10H1z" />
      <rect x="21" y="6" width="12" height="3.5" rx="1" />
      <path d="M26 19h4l-1 8h-4z" />
      <path d="M38 19h3l-1 5h-3z" />
    </>
  ),
  grenade: (
    <>
      <ellipse cx="30" cy="19" rx="11" ry="10" />
      <rect x="25" y="5" width="10" height="5" rx="1" />
      <path d="M35 6h10l-1 3.5H35z" />
      <circle cx="48" cy="9" r="4" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </>
  ),
  artillery: (
    <>
      <g transform="rotate(-38 26 18)">
        <rect x="21" y="2" width="10" height="26" rx="1" />
        <rect x="19" y="1" width="14" height="4" rx="1" />
      </g>
      <path d="M15 31 22 22l9 3 5 6z" />
      <path d="M36 21 44 27" stroke="currentColor" strokeWidth="2" />
      <ellipse cx="50" cy="26" rx="5" ry="3.5" />
    </>
  ),
  'vehicle-gun': (
    <>
      <path d="M5 22h46l5 6H2z" />
      <path d="M16 22v-5l4-4h18l5 4v5z" />
      <rect x="40" y="14" width="22" height="3.5" />
      <rect x="60" y="13" width="3" height="5.5" />
      <circle cx="29" cy="12" r="3" />
    </>
  ),
  melee: (
    <>
      <rect x="4" y="13" width="14" height="6" rx="2" />
      <rect x="18" y="9" width="3" height="14" rx="1" />
      <path d="M21 12.5h31c6 0 9 2 10 3.5-1 1.5-4 3.5-10 3.5H21z" />
    </>
  ),
  bullet: (
    <>
      <rect x="12" y="10" width="3" height="12" />
      <rect x="15" y="11" width="25" height="10" />
      <path d="M40 11h8c8 0 12 3 13 5-1 2-5 5-13 5h-8z" />
    </>
  ),
  bleedout: <path d="M32 2c-4 6-11 13-11 19a11 11 0 0 0 22 0c0-6-7-13-11-19z" />,
  wreck: (
    <path d="M32 1l4 9 9-5-3 9 10 1-8 6 8 7-10-1 1 9-7-6-4 9-4-9-7 6 1-9-10 1 8-7-8-6 10-1-3-9 9 5z" />
  ),
  obstacle: (
    <>
      <rect x="6" y="6" width="3" height="24" />
      <rect x="55" y="6" width="3" height="24" />
      <path
        d="M9 11l6 4 6-4 6 4 6-4 6 4 6-4 6 4 4-3M9 22l6 4 6-4 6 4 6-4 6 4 6-4 6 4 4-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
    </>
  ),
  fire: <path d="M32 2c2 7 11 11 11 20a11 9 0 0 1-22 0c0-5 3-8 5-10 0 4 2 6 4 6-1-6 0-11 2-16z" />,
};

/**
 * Generic fallback for a weapon class with no icon of its own: a flat
 * silhouette of its family (rifle, launcher, ...). It is decorative, drawn dimmer
 * than the real icons, and its tooltip (a `title` on the wrapper, so the row's text
 * stays the weapon name alone) marks it as generic. Same size
 * as the weapon icons, so a row does not shift between the two.
 */
export function WeaponFamilyGlyph({ family }: { family: WeaponFamily }) {
  return (
    <span title={FAMILY_LABEL_RU[family]} className="inline-flex shrink-0 opacity-40">
      <svg
        viewBox="0 0 64 32"
        width={32}
        height={16}
        fill="currentColor"
        aria-hidden="true"
        data-weapon-family={family}
      >
        {FAMILY_SHAPES[family]}
      </svg>
    </span>
  );
}
