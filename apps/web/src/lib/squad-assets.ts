import { MAP_IMAGE_SLUGS, VEHICLE_ICON_SLUGS, WEAPON_ICON_SLUGS } from './asset-manifest';

/**
 * Иконки Squad из daeks-archive/squad-assets, лежащие в `public/weapons`,
 * `public/vehicles`, `public/maps`. Строки из логов приходят как ассет-ид
 * движка (`BP_Weapon_M4_M203_C`, `BP_Projectile_HEAT`, `BP_BTR80`), а файлы
 * названы людскими слагами (`m4_m203`, `ak74`), поэтому весь матчинг — через
 * сравнение нормализованных строк: нижний регистр, без `bp_`/`_c` и без
 * разделителей.
 */

/** Латиница/цифры в нижнем регистре без подчёркиваний и дефисов. */
function squash(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Убирает из ассет-ид движка всё служебное: префиксы `BP_`, `Weapon_`,
 * `Projectile_`, `SQ_`, хвост `_C`, числовой суффикс инстанса.
 */
function assetCore(assetId: string): string {
  let core = assetId;
  const bp = core.match(/^bp[_-]/i);
  if (bp) core = core.slice(bp[0].length);
  for (const prefix of ['weapon', 'projectile', 'proj', 'sq']) {
    const m = core.match(new RegExp(`^${prefix}[_-]`, 'i'));
    if (m) {
      core = core.slice(m[0].length);
      break;
    }
  }
  const tail = core.match(/[_-]c$/i);
  if (tail) core = core.slice(0, -tail[0].length);
  const inst = core.match(/[_-]\d{4,}$/);
  if (inst) core = core.slice(0, -inst[0].length);
  return core;
}

const WEAPON_BY_SQUASHED: Map<string, string> = new Map(
  WEAPON_ICON_SLUGS.map((slug) => [squash(slug), slug]),
);

/**
 * Путь к иконке оружия для строки из лога: `BP_Weapon_AK74_C` →
 * `/weapons/ak74.png`. Сначала точное совпадение, затем самый короткий
 * слаг-префикс: `BP_Weapon_RPG7V2_C` без своего файла должен дать базовую
 * иконку `rpg7`, а не вариант конкретного боеприпаса вроде `rpg7v2tandem`.
 * `null` — иконки нет, в UI остаётся текст.
 */
export function weaponIconSrc(weapon: string | null | undefined): string | null {
  if (!weapon) return null;
  const key = squash(assetCore(weapon));
  if (key.length === 0) return null;
  const exact = WEAPON_BY_SQUASHED.get(key);
  if (exact) return `/weapons/${exact}.png`;
  let best: string | null = null;
  let bestLen = Infinity;
  for (const [squashed, slug] of WEAPON_BY_SQUASHED) {
    if (squashed.length < 4) continue;
    if (key.startsWith(squashed) || squashed.startsWith(key)) {
      if (squashed.length < bestLen) {
        best = slug;
        bestLen = squashed.length;
      }
    }
  }
  return best ? `/weapons/${best}.png` : null;
}

/** Классы каталога `vehicle_catalog` → обобщённая map-иконка техники. */
const VEHICLE_CLASS_ICON: Record<string, string> = {
  MBT: 'map_tank',
  IFV: 'map_trackedifv',
  APC: 'map_trackedapc',
  Recon: 'map_jeep_turret',
  Heli: 'map_transporthelo',
  Logi: 'map_truck_logistics',
  Transport: 'map_truck_transport',
  Boat: 'map_boat',
  Emplacement: 'map_antiair',
  Other: 'map_jeep',
};

const VEHICLE_ICON_SET = new Set(VEHICLE_ICON_SLUGS);

/**
 * Путь к иконке техники. Принимает класс из каталога (`IFV`) или ассет-ид
 * (`BP_BTR80`, `Tigr_RWS`) — тогда класс выводится эвристикой по имени.
 */
export function vehicleIconSrc(vehicle: string | null | undefined): string | null {
  if (!vehicle) return null;
  let slug = VEHICLE_CLASS_ICON[vehicle];
  if (!slug) slug = guessVehicleSlug(assetCore(vehicle)) ?? undefined;
  if (!slug || !VEHICLE_ICON_SET.has(slug)) return null;
  return `/vehicles/${slug}.png`;
}

/** Грубая классификация по подстрокам ассет-ида техники. */
function guessVehicleSlug(assetId: string): string | null {
  const s = squash(assetId);
  const rules: Array<[RegExp, string]> = [
    [/t72|t62|t80|t90|t14|abrams|m1a|leopard|challenger|fv4034|leclerc|mbt|tank/, 'map_tank'],
    [/bmp|bradley|m2a|warrior|fv510|lav6|lav_6|ifv|lav25/, 'map_trackedifv'],
    [/btr|stryker|m1126|lav_|mrap|coyote|tigr|brdm|fv107|scimitar|apc/, 'map_trackedapc'],
    [/mi8|mi17|mi24|uh60|blackhawk|ch146|heli|a10|su25|tornado|jet/, 'map_transporthelo'],
    [/boat|rhib/, 'map_boat'],
    [/bike|quad/, 'map_motorcycle'],
    [/antiair|zu23|shilka|emplacement|mortar/, 'map_antiair'],
    [/logi|supply|ammo/, 'map_truck_logistics'],
    [/technical|jeep|turret/, 'map_jeep_turret'],
    [/truck|ural|kamaz|hemtt/, 'map_truck_transport'],
  ];
  for (const [re, slug] of rules) {
    if (re.test(s)) return slug;
  }
  return null;
}

const MAP_BY_SQUASHED: Map<string, string> = new Map(
  MAP_IMAGE_SLUGS.map((slug) => [squash(slug), slug]),
);

/**
 * Путь к изображению карты для строки уровня: `Mutaha` / `Al_Basrah` /
 * `fools_road v1` → `/maps/Mutaha.png`. Нормализация та же, что у оружия,
 * плюс отсекается суффикс слоя (`_RAAS_v1`, `Invasion`).
 */
export function mapImageSrc(map: string | null | undefined): string | null {
  if (!map) return null;
  const base = map
    .replace(/\.(umap|sqmap)$/i, '')
    .replace(/[_-](raas|invasion|insurgency|tc|skirmish|aas|seed|destruction|v\d+)([_-].*)?$/i, '');
  const key = squash(base);
  if (key.length === 0) return null;
  const exact = MAP_BY_SQUASHED.get(key);
  if (exact) return `/maps/${exact}.png`;
  for (const [squashed, slug] of MAP_BY_SQUASHED) {
    if (key.startsWith(squashed) && squashed.length >= 5) return `/maps/${slug}.png`;
  }
  return null;
}
