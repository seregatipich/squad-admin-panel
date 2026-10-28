import { engineBaseName } from './squad-assets';

/**
 * Weapon families for the generic fallback glyph, shown for a weapon class that
 * has no icon of its own (docs/components/web/game-assets.md, "Generic family
 * glyphs"). A family says what kind of weapon a class is, never which weapon.
 * The last six are causes rather than weapons: a class the log writes where no
 * weapon can be named (a bleed-out, a bullet of many guns, a burning wreck).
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
  'melee',
  'bullet',
  'bleedout',
  'wreck',
  'obstacle',
  'fire',
] as const;

export type WeaponFamily = (typeof WEAPON_FAMILIES)[number];

/**
 * Classes that name a cause instead of a weapon, tested before the weapon rules
 * (the order is part of the data). Soldier pawns are deaths of a downed player
 * whose wound the log does not name (`death` rows of a bleed-out); wreck causes
 * are a vehicle that burns or explodes; generic projectiles name a calibre, not a
 * gun, so they get the family the calibre settles (an artillery shell, a .338
 * sniper bullet, an autocannon round) or the bullet glyph.
 */
const CAUSE_RULES: readonly (readonly [WeaponFamily, RegExp])[] = [
  ['bleedout', /^soldiers?_/],
  ['wreck', /destroy|burn|obliterate|ammocook|crash|knockedout|wreck/],
  ['artillery', /^projectile_(?:\d+mm_artillery|\d+lb_bomb)/],
  ['melee', /^projectile_melee$/],
  ['sniper', /^projectile_338$/],
  ['vehicle-gun', /^projectile_(?:23|25|30|35|40)mm/],
  ['launcher', /^projectile_riflegrenade/],
  ['bullet', /^projectile(?:_|$)/],
  ['grenade', /^grenade$/],
  ['obstacle', /razor_?wire|hescowall|observationtower|sandbag/],
  ['fire', /tirefire/],
];

/** Logistics trucks as a cause (a roadkill): a glyph would claim a weapon the class does not name. */
const NO_FAMILY = /logi/;

/**
 * Which family a class belongs to, tested against the bare class name in
 * lower case. The first rule that matches wins, so the order is part of the
 * data: the specific kinds (sniper, artillery, launcher rounds, mounted guns)
 * come before the broad prefixes of the infantry weapons.
 *
 * A rule names a weapon the game ships, or a part of the class name that only
 * that kind of weapon carries (`_proj` rounds, `coax`, `mortar`). A class that
 * fits no rule has no glyph rather than a guessed one. Soldier pawns, generic
 * projectiles and wreck causes never reach these rules: {@link CAUSE_RULES} takes them first.
 *
 * Where the blueprint dump settles a class, the rule follows its folder: a bare
 * `_he`, `heat` or `c6` token must not pull an infantry or hand-held class into
 * `vehicle-gun` (`BP_C6`, `BP_M3MAAWS_Heat`, `*_UGL_HE`), and a class the dump
 * contradicts itself on (`BP_HK416_SDO`, `BP_G3A3_Drum`) gets no family.
 */
const FAMILY_RULES: readonly (readonly [WeaponFamily, RegExp])[] = [
  ['sniper', /sniper|dmr|(?:^|_)(?:svdm?|vss|keskin)(?:_|$)/],
  ['artillery', /mortar|^bm21|howitzer|155mm|(?:^|_)grad(?:_|$)/],
  [
    'launcher',
    /(?:^|_)proj\d*(?:_|$)|spg9|m3m(?:aaws|dfsw)|fnfal_gl_heat(?!_rifle)|(?:^|_)(?:ugl|m320|mgl|rpg\d\w*|nlaw|pf-?98|dzj-?08|smaw|c90|ffv\d+\w*|hydra70|s8|m72a\d\w*|at4|javelin|hj-?73c?|konkurs|tow)(?:_|$)/,
  ],
  [
    'vehicle-gun',
    /(?:^|_)(?:ap|apfsds|coax|pkt|he|heat|zpt-?\d+\w*|zpl-?\d+\w*|zta\w*|ztd\w*|zsl\d+|zbd\d+\w*|2a\d+\w*|l55|m68a2|m256a1|kba3|m252|qtj02|mg253|m134\w*|ctm131|csk131|qjz-?89|zu-?23|kord|dshk|cupola|crows|rws|doorgun|50cal|technical\w*|m2|turret|kt762|(?:aslav|lav\d*|coyote)_762)(?:_|$)|_mag58(?:_|$)|c16_c6|c6_luvw|^emplaced|sancak/,
  ],
  ['grenade', /frag|^c13|^rgo/],
  ['melee', /knife|bayonet|melee|shovel/],
  [
    'machine-gun',
    /^(?:rpd|mg3|m249|minimi|maximi|f89|m240|qjy|qjb|pkm|rpk|m60|c9a2|c6(?:a1)?(?:_tripod)?$|mag58$)/,
  ],
  ['smg', /^(?:mp5|mp7|qcw|ump|pp19|ppsh)/],
  [
    'rifle',
    /^(?:qbz|ak101|ak74|akm|m4|m16|ef88|malyuk|aug|sks|g3(?!a3_drum)|hk416(?!_sdo)|hk417|m14|m1carbine|leeenfield|mosin|asval|mpt76|c[78]a)/,
  ],
];

/**
 * Family of a weapon class, for the glyph shown when neither `weaponIconSrc` nor
 * `vehicleCauseIconSrc` finds an icon. It does not look at the manifest: a class
 * with an icon of its own never reaches the glyph.
 *
 * @param weapon - the engine class from a combat log row (`BP_QBZ191_Holo`)
 * @returns the family, or `null` when the class does not clearly belong to one
 */
export function weaponFamily(weapon: string | null | undefined): WeaponFamily | null {
  if (!weapon) return null;
  const name = engineBaseName(weapon).toLowerCase();
  const cause = CAUSE_RULES.find(([, rule]) => rule.test(name))?.[0];
  if (cause) return cause;
  if (NO_FAMILY.test(name)) return null;
  return FAMILY_RULES.find(([, rule]) => rule.test(name))?.[0] ?? null;
}
