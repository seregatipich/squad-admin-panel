import { engineBaseName } from './squad-assets';

/**
 * Weapon families for the generic fallback glyph, shown for a weapon class that
 * has no icon of its own (docs/components/web/game-assets.md, "Generic family
 * glyphs"). A family says what kind of weapon a class is, never which weapon.
 */
export const WEAPON_FAMILIES = [
  'rifle',
  'smg',
  'machine-gun',
  'sniper',
  'launcher',
  'grenade',
  'artillery',
  'vehicle-gun',
] as const;

export type WeaponFamily = (typeof WEAPON_FAMILIES)[number];

/**
 * Classes that never get a glyph, mirroring "Classes without an icon on
 * purpose" in game-assets.md: soldier pawns, generic projectiles and vehicle
 * wreck causes. A glyph there would claim a weapon kind the class does not name.
 */
const NO_FAMILY =
  /^soldiers?_|^projectile|destroy|burn|obliterate|ammocook|crash|knockedout|wreck|logi/;

/**
 * Which family a class belongs to, tested against the bare class name in
 * lower case. The first rule that matches wins, so the order is part of the
 * data: the specific kinds (sniper, artillery, launcher rounds, mounted guns)
 * come before the broad prefixes of the infantry weapons.
 *
 * A rule names a weapon the game ships, or a part of the class name that only
 * that kind of weapon carries (`_proj` rounds, `coax`, `mortar`). A class that
 * fits no rule has no glyph rather than a guessed one, which is why soldier
 * pawns, generic projectiles and vehicle wreck causes never get one.
 */
const FAMILY_RULES: readonly (readonly [WeaponFamily, RegExp])[] = [
  ['sniper', /sniper|dmr|(?:^|_)(?:svdm?|vss|keskin)(?:_|$)/],
  ['artillery', /mortar|^bm21|howitzer|155mm|(?:^|_)grad(?:_|$)/],
  [
    'launcher',
    /(?:^|_)proj\d*(?:_|$)|spg9|(?:^|_)(?:rpg\d\w*|nlaw|pf-?98|dzj-?08|smaw|c90|ffv\d+\w*|hydra70|s8|m72a\d\w*|at4|javelin|hj-?73c?|konkurs|tow)(?:_|$)/,
  ],
  [
    'vehicle-gun',
    /(?:^|_)(?:ap|apfsds|coax|pkt|he|heat|zpt-?\d+\w*|zpl-?\d+\w*|zta\w*|ztd\w*|zsl\d+|zbd\d+\w*|2a\d+\w*|l55|m68a2|m256a1|kba3|m252|qtj02|mg253|m134\w*|ctm131|csk131|qjz-?89|zu-?23|kord|dshk|cupola|crows|rws|doorgun|50cal|technical\w*|m2|mag58|turret|c6|kt762|(?:aslav|lav\d*|coyote)_762)(?:_|$)|^emplaced|sancak/,
  ],
  ['grenade', /frag|^c13|^rgo/],
  ['machine-gun', /^(?:rpd|mg3|m249|minimi|maximi|f89|m240|qjy|qjb|pkm|rpk|m60)/],
  ['smg', /^(?:mp5|mp7|qcw|ump|pp19|ppsh)/],
  [
    'rifle',
    /^(?:qbz|ak101|ak74|akm|m4|m16|ef88|malyuk|aug|sks|g3|hk416|hk417|m14|m1carbine|leeenfield|mosin|asval|mpt76|c[789]a)/,
  ],
];

/**
 * Family of a weapon class, for the glyph shown when `weaponIconSrc` finds no
 * icon. It does not look at the manifest: a class with an icon of its
 * own never reaches the glyph.
 *
 * @param weapon - the engine class from a combat log row (`BP_QBZ191_Holo`)
 * @returns the family, or `null` when the class does not clearly belong to one
 */
export function weaponFamily(weapon: string | null | undefined): WeaponFamily | null {
  if (!weapon) return null;
  const name = engineBaseName(weapon).toLowerCase();
  if (NO_FAMILY.test(name)) return null;
  return FAMILY_RULES.find(([, rule]) => rule.test(name))?.[0] ?? null;
}
