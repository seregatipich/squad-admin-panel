import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAP_ALIASES,
  MAP_IMAGES,
  VEHICLE_ASSET_ICONS,
  VEHICLE_CLASS_ICONS,
  VEHICLE_ICONS,
  WEAPON_ALIASES,
  WEAPON_ICONS,
} from './asset-manifest';
import { assetKey } from './squad-assets';

const PUBLIC_DIR = join(__dirname, '..', '..', 'public');

/** Names of the files in `public/<folder>`, extension included. */
function filesOnDisk(folder: string): string[] {
  return readdirSync(join(PUBLIC_DIR, folder)).sort();
}

describe.each([
  ['weapons', WEAPON_ICONS],
  ['vehicles', VEHICLE_ICONS],
  ['maps', MAP_IMAGES],
] as const)('manifest of public/%s', (folder, slugs) => {
  it('lists exactly the files on disk', () => {
    expect([...slugs].map((slug) => `${slug}.webp`).sort()).toEqual(filesOnDisk(folder));
  });

  it('has no two names that differ only in case or separators', () => {
    const keys = slugs.map((slug) => slug.toLowerCase().replace(/[^a-z0-9]/g, ''));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('aliases', () => {
  it('point at images in the manifest', () => {
    expect(WEAPON_ICONS).toEqual(expect.arrayContaining(Object.values(WEAPON_ALIASES)));
    expect(MAP_IMAGES).toEqual(expect.arrayContaining(Object.values(MAP_ALIASES)));
    const vehicleIcons = [
      ...Object.values(VEHICLE_ASSET_ICONS),
      ...Object.values(VEHICLE_CLASS_ICONS),
    ];
    expect(VEHICLE_ICONS).toEqual(expect.arrayContaining(vehicleIcons));
  });

  it('are not redundant: no weapon alias equals an icon name, and no two share a key', () => {
    const fileKeys = new Set(WEAPON_ICONS.map(assetKey));
    const aliasKeys = Object.keys(WEAPON_ALIASES).map(assetKey);
    expect(aliasKeys.filter((key) => fileKeys.has(key))).toEqual([]);
    expect(new Set(aliasKeys).size).toBe(aliasKeys.length);
  });
});
