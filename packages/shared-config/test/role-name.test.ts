import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalizeRoleName } from '../src/role-name.js';

/**
 * The repo root, found by walking up to `pnpm-workspace.yaml`: the Stryker sandbox runs this file from
 * `.stryker-tmp/sandbox-*`, so a fixed number of `../` would land inside the package.
 */
function repoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('pnpm-workspace.yaml not found above the test file');
    dir = parent;
  }
  return dir;
}

describe('normalizeRoleName', () => {
  it('strips the USA faction prefix and numeric suffix', () => {
    expect(normalizeRoleName('USA_Rifleman_01')).toBe('Rifleman');
    expect(normalizeRoleName('USA_SL_01')).toBe('SL');
    expect(normalizeRoleName('USA_Medic_02')).toBe('Medic');
    expect(normalizeRoleName('USA_AutoRifleman_01')).toBe('AutoRifleman');
    expect(normalizeRoleName('USA_HAT_01')).toBe('HAT');
  });

  it('strips the RGF faction prefix and numeric suffix', () => {
    expect(normalizeRoleName('RGF_SL_01')).toBe('SL');
    expect(normalizeRoleName('RGF_Rifleman_03')).toBe('Rifleman');
    expect(normalizeRoleName('RGF_Crewman_01')).toBe('Crewman');
    expect(normalizeRoleName('RGF_LAT_01')).toBe('LAT');
  });

  it('strips the MEA faction prefix and numeric suffix', () => {
    expect(normalizeRoleName('MEA_Grenadier_01')).toBe('Grenadier');
    expect(normalizeRoleName('MEA_Marksman_01')).toBe('Marksman');
    expect(normalizeRoleName('MEA_Machinegunner_01')).toBe('Machinegunner');
  });

  it('strips the INS faction prefix, including kits with no numeric suffix', () => {
    expect(normalizeRoleName('INS_Medic')).toBe('Medic');
    expect(normalizeRoleName('INS_Rifleman_01')).toBe('Rifleman');
    expect(normalizeRoleName('INS_Sapper_01')).toBe('Sapper');
  });

  it('strips the BAF faction prefix and numeric suffix', () => {
    expect(normalizeRoleName('BAF_Rifleman_01')).toBe('Rifleman');
    expect(normalizeRoleName('BAF_SL_01')).toBe('SL');
    expect(normalizeRoleName('BAF_Pilot_01')).toBe('Pilot');
  });

  it('strips the CAF faction prefix and numeric suffix', () => {
    expect(normalizeRoleName('CAF_Rifleman_01')).toBe('Rifleman');
    expect(normalizeRoleName('CAF_Medic_01')).toBe('Medic');
  });

  it('strips the USMC faction prefix and numeric suffix', () => {
    expect(normalizeRoleName('USMC_Rifleman_01')).toBe('Rifleman');
    expect(normalizeRoleName('USMC_HAT_01')).toBe('HAT');
    expect(normalizeRoleName('USMC_Pilot_01')).toBe('Pilot');
  });

  it('unifies the same kit across factions to the same normalized name', () => {
    expect(normalizeRoleName('USA_Medic_01')).toBe(normalizeRoleName('RGF_Medic_01'));
    expect(normalizeRoleName('MEA_SL_01')).toBe(normalizeRoleName('INS_SL_01'));
  });

  it('returns null for null, undefined, or empty input', () => {
    expect(normalizeRoleName(null)).toBeNull();
    expect(normalizeRoleName(undefined)).toBeNull();
    expect(normalizeRoleName('')).toBeNull();
    expect(normalizeRoleName('   ')).toBeNull();
  });

  it.each([
    ['IMF_Rifleman_01', 'Rifleman'],
    ['ADF_Medic_01', 'Medic'],
    ['PLA_SL_01', 'SL'],
    ['WPMC_Crewman_01', 'Crewman'],
    ['VDV_Rifleman_01', 'Rifleman'],
    ['TLF_Rifleman_01', 'Rifleman'],
    ['PLANMC_Rifleman_01', 'Rifleman'],
    ['PLAAGF_SLCrewman_01', 'SLCrewman'],
  ])('reads the faction of %s from its first token', (role, kit) => {
    expect(normalizeRoleName(role)).toBe(kit);
  });

  it('accepts every faction id of the Squad 10.6 unit list', () => {
    const factions = [
      'ADF',
      'AFU',
      'BAF',
      'CAF',
      'CRF',
      'GFI',
      'IMF',
      'MEI',
      'PLA',
      'PLAAGF',
      'PLANMC',
      'RGF',
      'TLF',
      'USA',
      'USMC',
      'VDV',
      'WPMC',
    ];
    for (const faction of factions) {
      expect(normalizeRoleName(`${faction}_Rifleman_01`), faction).toBe('Rifleman');
    }
  });

  it('normalises every role id in the committed real ListPlayers samples', () => {
    const sampleFile = readFileSync(
      path.join(repoRoot(), 'apps/workers/test/rcon/parse-list-players.test.ts'),
      'utf8',
    );
    const roles = [...sampleFile.matchAll(/Role: ([A-Z]+_[A-Za-z0-9_]+)/g)].map(
      (match) => match[1],
    );
    expect(roles).toContain('IMF_Rifleman_01');
    for (const role of roles) {
      expect(normalizeRoleName(role), role).not.toBeNull();
    }
  });

  it('returns null for the faction-less Unarmed role of an unassigned player', () => {
    expect(normalizeRoleName('Unarmed')).toBeNull();
  });

  it('accepts a faction token at both length boundaries (2 and 8 letters)', () => {
    expect(normalizeRoleName('AB_Rifleman_01')).toBe('Rifleman');
    expect(normalizeRoleName('ABCDEFGH_Rifleman_01')).toBe('Rifleman');
  });

  it('returns null for a faction token that is not 2 to 8 upper-case letters', () => {
    expect(normalizeRoleName('X_Rifleman_01')).toBeNull();
    expect(normalizeRoleName('ABCDEFGHI_Rifleman_01')).toBeNull();
    expect(normalizeRoleName('US4_Rifleman_01')).toBeNull();
  });

  it('returns null for a malformed role-string with no kit segment', () => {
    expect(normalizeRoleName('USA')).toBeNull();
    expect(normalizeRoleName('USA_01')).toBeNull();
    expect(normalizeRoleName('Rifleman_01')).toBeNull();
  });

  it('is case-sensitive on the faction prefix (lowercase is unrecognized)', () => {
    expect(normalizeRoleName('usa_Rifleman_01')).toBeNull();
  });
});
