/**
 * client-assets-reader.test.ts — the reader of the client import follows the game's inheritance
 * the way the game does (issue #297).
 *
 * `scripts/client-assets/index.py` indexes the CUE4Parse JSON dump, `lib.py` walks the inheritance
 * chain and reads class default object (CDO) properties, and `exports.py` writes `weapons.tsv` and
 * `vehicles.tsv` from them (docs/components/web/game-assets.md, "Reproducing the client import").
 * The full dump lives outside the repository, so this test writes a small dump of the same shape
 * and runs the real scripts on it. It pins five behaviours that each lost rows of the export:
 * a parent named in `SuperStruct`, a parent path that differs in case only, a child
 * `WeaponConfig` that keeps the parent's `ProjectileClass`, a weapon whose blueprint name has no
 * `BP_` prefix, and a vehicle map icon from an inherited `SQMapIconComponent`.
 *
 * The scripts are Python 3 standard-library code, run with `python3 -I` as in the recipe of the
 * document; `ci` runs this suite on the runner host, which has python3.
 *
 * Run: `pnpm exec tsx --test scripts/client-assets-reader.test.ts`
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const CLIENT_ASSETS = path.join(REPOSITORY_ROOT, 'scripts/client-assets');

const BASE = '/Game/Blueprints/Items/Weapons/BP_Base';
const PROJECTILE = '/Game/Blueprints/Projectiles/BP_Projectile_30mm_AP';
const HUD_TEXTURE = '/Game/UI/HUD/Inventory/Weapons/VehicleWeapons/30mm_ap';
const VMK = '/Game/Vehicles/MTLB/BP_MTLB_VMK_MIL';
const STATIC_UI_DATA = '/Game/UI/StaticData/JeepUIStaticData';
const MAP_ICON = '/Game/UI/Widgets/Vehicles/VehicleMapIcons/map_trackedjeep';

type JsonExport = { Type: string; Name: string; [key: string]: unknown };

/** An object reference as CUE4Parse writes it: `ObjectPath` is `<package>.<export>`. */
function ref(pkg: string): { ObjectPath: string; ObjectName: string } {
  const name = pkg.slice(pkg.lastIndexOf('/') + 1);
  return { ObjectPath: `${pkg}.${name}`, ObjectName: name };
}

function classExport(name: string, parentKey?: 'Super' | 'SuperStruct', parent?: string) {
  return {
    Type: 'BlueprintGeneratedClass',
    Name: `${name}_C`,
    ...(parentKey && parent ? { [parentKey]: ref(parent) } : {}),
  };
}

function defaults(name: string, properties: Record<string, unknown>): JsonExport {
  return { Type: `${name}_C`, Name: `Default__${name}_C`, Properties: properties };
}

/** The dump: every package is a JSON array of exports under `out/json/SquadGame/Content`. */
const PACKAGES: Record<string, JsonExport[]> = {
  [BASE]: [
    classExport('BP_Base'),
    defaults('BP_Base', {
      DisplayName: { SourceString: 'Base weapon', LocalizedString: 'Base weapon' },
      HUDSelectedTexture: ref(HUD_TEXTURE),
      WeaponConfig: { ProjectileClass: ref(PROJECTILE), RoundsPerMinute: 600 },
    }),
  ],
  '/Game/Blueprints/Projectiles/BP_Projectile_30mm_AP': [classExport('BP_Projectile_30mm_AP')],
  // parent in `SuperStruct`, spelled in lower case; the child changes one field of `WeaponConfig`
  '/Game/Blueprints/Items/Weapons/BP_Child': [
    classExport('BP_Child', 'SuperStruct', BASE.toLowerCase()),
    defaults('BP_Child', { WeaponConfig: { RoundsPerMinute: 300 } }),
  ],
  // a vehicle weapon: the blueprint name has no `BP_` prefix
  '/Game/Vehicles/LAV/LAV_M252_AP': [
    classExport('LAV_M252_AP', 'Super', BASE),
    defaults('LAV_M252_AP', { WeaponConfig: { RoundsPerMinute: 120 } }),
  ],
  [VMK]: [
    classExport('BP_MTLB_VMK_MIL'),
    {
      Type: 'SQMapIconComponent',
      Name: 'MapIcon_GEN_VARIABLE',
      Properties: { IconTexture: ref(MAP_ICON), Scale: 1 },
    },
    defaults('BP_MTLB_VMK_MIL', {
      VehicleType: 'ESQVehicleType::APCTracked',
      UsableData: { DisplayName: { SourceString: 'MT-LB VMK', LocalizedString: 'MT-LB VMK' } },
    }),
  ],
  // inherits the map icon: names no `StaticUIData` and no component of its own
  // names its StaticUIData in lower case
  '/Game/Vehicles/Jeep/BP_Jeep': [
    classExport('BP_Jeep'),
    defaults('BP_Jeep', {
      VehicleType: 'ESQVehicleType::Jeep',
      UsableData: { DisplayName: { SourceString: 'Jeep', LocalizedString: 'Jeep' } },
      StaticUIData: ref(STATIC_UI_DATA.toLowerCase()),
    }),
  ],
  [STATIC_UI_DATA]: [
    classExport('JeepUIStaticData'),
    defaults('JeepUIStaticData', { MapIcon: ref(MAP_ICON) }),
  ],
  '/Game/Vehicles/MTLB/BP_MTLB_INS': [
    classExport('BP_MTLB_INS', 'SuperStruct', VMK),
    defaults('BP_MTLB_INS', {}),
  ],
};

let work: string;
let exportDirectory: string;

function environment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    CLIENT_ASSETS_WORK: work,
    CLIENT_ASSETS_REPO: REPOSITORY_ROOT,
    CLIENT_ASSETS_EXPORT: exportDirectory,
  };
}

/** Runs a script of `scripts/client-assets` on the fixture dump and returns its stdout, failing the test with its stderr when it stops. */
function python(args: string[]): string {
  const run = spawnSync('python3', ['-I', ...args], { encoding: 'utf8', env: environment() });
  assert.equal(run.status, 0, `python3 ${args.join(' ')} stopped: ${run.stderr}`);
  return run.stdout;
}

/** Runs `code` with `lib.py` imported, as the scripts of the folder do, and returns the JSON it printed. */
function inLib(code: string): unknown {
  const program = `import sys, json; sys.path.insert(0, ${JSON.stringify(CLIENT_ASSETS)})\nfrom lib import *\n${code}`;
  return JSON.parse(python(['-c', program]));
}

/** The rows of a TSV export as objects keyed by the header. */
function readTable(name: string): Record<string, string>[] {
  const [header = '', ...lines] = readFileSync(path.join(exportDirectory, name), 'utf8')
    .trimEnd()
    .split('\n');
  const columns = header.split('\t');
  return lines.map((line) => {
    const cells = line.split('\t');
    return Object.fromEntries(columns.map((column, i) => [column, cells[i] ?? '']));
  });
}

describe('client-assets reader', () => {
  before(() => {
    work = `${mkdtempSync(path.join(tmpdir(), 'client-assets-reader-'))}/`;
    exportDirectory = path.join(work, 'export/');
    mkdirSync(exportDirectory);
    const content = path.join(work, 'out/json/SquadGame/Content');
    for (const [pkg, exports] of Object.entries(PACKAGES)) {
      const file = path.join(content, `${pkg.slice('/Game/'.length)}.json`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(exports));
    }
    mkdirSync(path.join(content, 'Settings/Factions'), { recursive: true });
    writeFileSync(
      path.join(content, 'Settings/Factions/FactionTable.json'),
      JSON.stringify([{ Rows: {} }]),
    );
    python([path.join(CLIENT_ASSETS, 'index.py')]);
    python([path.join(CLIENT_ASSETS, 'exports.py')]);
    for (const folder of ['tex-weapons', 'tex-ui', 'tex-refs']) {
      mkdirSync(path.join(work, 'out', folder), { recursive: true });
      writeFileSync(path.join(work, 'out', folder, '_report.tsv'), '');
    }
    python([path.join(CLIENT_ASSETS, 'weapons.py')]);
  });

  after(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it('follows a parent named in SuperStruct, whatever the case of its path', () => {
    assert.deepEqual(inLib('print(json.dumps(chain("/Game/Blueprints/Items/Weapons/BP_Child")))'), [
      '/Game/Blueprints/Items/Weapons/BP_Child',
      BASE,
    ]);
    assert.deepEqual(inLib('print(json.dumps(chain("/Game/Vehicles/MTLB/BP_MTLB_INS")))'), [
      '/Game/Vehicles/MTLB/BP_MTLB_INS',
      VMK,
    ]);
  });

  it('merges a partial child WeaponConfig over the parent, which keeps its other fields', () => {
    const [merged, source] = inLib(
      'print(json.dumps(prop_struct("/Game/Blueprints/Items/Weapons/BP_Child", "WeaponConfig")))',
    ) as [Record<string, unknown>, string];
    assert.deepEqual(merged, { ProjectileClass: ref(PROJECTILE), RoundsPerMinute: 300 });
    assert.equal(source, '/Game/Blueprints/Items/Weapons/BP_Child');
  });

  it('answers null for a struct no class of the chain sets', () => {
    assert.deepEqual(
      inLib('print(json.dumps(prop_struct("/Game/Blueprints/Items/Weapons/BP_Child", "Missing")))'),
      [null, null],
    );
  });

  it('exports the child weapon with the projectile it inherits', () => {
    const child = readTable('weapons.tsv').find((row) => row.class === 'Child');
    assert.equal(child?.projectile_class, 'Projectile_30mm_AP');
    assert.equal(child?.hud_texture, HUD_TEXTURE);
    assert.equal(child?.hud_texture_source, 'parent:BP_Base');
  });

  it('exports a weapon whose blueprint name has no BP_ prefix, with its class name intact', () => {
    const weapon = readTable('weapons.tsv').find((row) => row.class === 'LAV_M252_AP');
    assert.equal(weapon?.hud_texture, HUD_TEXTURE);
    assert.equal(weapon?.projectile_class, 'Projectile_30mm_AP');
    assert.equal(weapon?.blueprint, '/Game/Vehicles/LAV/LAV_M252_AP');
  });

  it('lists the weapons of weapon-rows.json with the same rules', () => {
    const rows = JSON.parse(readFileSync(path.join(work, 'weapon-rows.json'), 'utf8')) as {
      class: string;
      proj: string;
    }[];
    const byClass = Object.fromEntries(rows.map((row) => [row.class, row.proj]));
    assert.equal(byClass.Child, PROJECTILE);
    assert.equal(byClass.LAV_M252_AP, PROJECTILE);
  });

  it('reads the MapIcon of a StaticUIData whose path differs in case only', () => {
    const vehicle = readTable('vehicles.tsv').find((row) => row.blueprint_class === 'BP_Jeep');
    assert.equal(vehicle?.static_ui_data, 'JeepUIStaticData');
    assert.equal(vehicle?.map_icon, 'map_trackedjeep');
  });

  it('keeps the first of two packages whose paths differ in case only and warns', () => {
    const collision = `${mkdtempSync(path.join(tmpdir(), 'client-assets-collision-'))}/`;
    try {
      for (const pkg of ['Blueprints/BP_Twin', 'Blueprints/bp_twin']) {
        const file = path.join(collision, 'out/json/SquadGame/Content', `${pkg}.json`);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify([classExport(pkg.slice(pkg.indexOf('/') + 1))]));
      }
      const run = (args: string[]) =>
        spawnSync('python3', ['-I', ...args], {
          encoding: 'utf8',
          env: { ...environment(), CLIENT_ASSETS_WORK: collision },
        });
      assert.equal(run([path.join(CLIENT_ASSETS, 'index.py')]).status, 0);
      const program = `import sys, json; sys.path.insert(0, ${JSON.stringify(CLIENT_ASSETS)})\nfrom lib import *\nprint(json.dumps(chain("/Game/Blueprints/bp_twin")))`;
      const lookup = run(['-c', program]);
      assert.equal(lookup.status, 0, lookup.stderr);
      assert.deepEqual(JSON.parse(lookup.stdout), ['/Game/Blueprints/BP_Twin']);
      assert.match(
        lookup.stderr,
        /Game\/Blueprints\/BP_Twin and \/Game\/Blueprints\/bp_twin differ in case only/,
      );
    } finally {
      rmSync(collision, { recursive: true, force: true });
    }
  });

  it('reads the map icon of an inherited SQMapIconComponent', () => {
    const vehicle = readTable('vehicles.tsv').find((row) => row.blueprint_class === 'BP_MTLB_INS');
    assert.equal(vehicle?.map_icon, 'map_trackedjeep');
    assert.equal(vehicle?.static_ui_data, '');
  });
});
