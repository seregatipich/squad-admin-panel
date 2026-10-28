"""Writes packages/shared-config/src/vehicle-blueprints.ts (the table from engine blueprint class to
vehicle_catalog id) and the migration that adds the catalog rows the table points to.

usage: python3 -I vehicle_blueprints.py [vehicles.tsv [turret-classes.txt [output.ts [migration.sql]]]]

The inputs default to the copies committed in scripts/client-assets/data/ (what they are and how they are
regenerated from a client build: docs/components/web/game-assets.md, "Rules of the table"); the output
defaults to the table in packages/shared-config. scripts/vehicle-blueprints.test.ts runs this script on the committed inputs and
fails when the committed table differs from its output.

`vehicles.tsv` is the file that exports.py writes (every vehicle blueprint of the client build; only the
columns blueprint_class, display_name, vehicle_type and static_ui_data are read). `turret-classes.txt` lists the turret and
seat blueprints of the same build, one class per line. Each blueprint is decided here, once, by the rules
below; the TypeScript table is the result, so the runtime never guesses a vehicle from a class name
(issue #171). A blueprint that no rule names stays out of the table and is reported as uncatalogued.

A blueprint belongs to a catalog vehicle when it is the same hull with the same weapon or role in another
skin, faction or camouflage. A different weapon or role (an anti-air or a logistics variant of a combat hull,
an M240 variant of an M2 vehicle) is another vehicle and gets no entry.

The log-ingest parser stores the class of the pawn a player sits in, and a gunner sits in a turret pawn
(`BP_M1A2_Turret_Woodland`), which vehicles.tsv does not list. A turret class gets the entry of its hull by
one rule, applied here and not at run time: remove the one `turret` token (any case) from the class name,
and when the result is a hull of the table, the turret has the hull's catalog id. A turret whose name has
another shape (`BP_M1A2_Loaders_Turret`, `BP_CROWS_Turret`) or whose hull is not in the table stays out.

The 23 catalog vehicles seeded by migration 0032 are decided by the rules above. Every other vehicle
blueprint of the build (a ground vehicle, a boat or a helicopter; emplacements, mortars and deployables are
not vehicles) is a new catalog vehicle: blueprints with the same display name (ignoring case) are one
vehicle, its asset id is the shortest class name without `BP_` (ties broken by code point), its names are
the game's display name, and its class follows the vehicle type of the client (CLASS_BY_VEHICLE_TYPE).
The rows are written as an insert-if-missing migration: a row an operator edited is never overwritten, and
the English name doubles as the Russian one because the client has no Russian text.

A turret pawn that no hull of the table claims stays in UNPAIRED_TURRET_CLASSES: it is a pawn of a vehicle
(the client names it) but cannot be told which one, so the log-ingest parser keeps it as the vehicle the
player sits in and the catalog does not resolve it.
"""
import csv
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUTPUT = os.path.join(REPO, 'packages/shared-config/src/vehicle-blueprints.ts')
MIGRATION = os.path.join(REPO, 'packages/db/drizzle/0170_vehicle_catalog_client_vehicles.sql')

# The ids seeded into vehicle_catalog by migration 0032 and their English names.
CATALOG = {
    'BTR82A': 'BTR-82A', 'BTR80': 'BTR-80', 'MTLB_VMK': 'MT-LB VMK', 'Tigr_RWS': 'GAZ Tigr (RWS)',
    'T72B3': 'T-72B3', 'T62': 'T-62', 'BMP1': 'BMP-1', 'BMP2': 'BMP-2', 'M1A2': 'M1A2 Abrams',
    'M2A3': 'M2A3 Bradley', 'LAV25': 'LAV-25', 'M1126_CROWS_M2': 'M1126 Stryker (CROWS)',
    'MRAP_M2': 'M-ATV (M2)', 'FV4034': 'FV4034 Challenger 2', 'FV510': 'FV510 Warrior',
    'FV107': 'FV107 Scimitar', 'Coyote': 'Coyote', 'Ural375': 'Ural-375D', 'Logi_Truck': 'Logistics Truck',
    'Technical_DShK': 'Technical (DShK)', 'MI8': 'Mi-8', 'UH60': 'UH-60 Black Hawk', 'RHIB': 'RHIB',
}

# Display names (lower case) that name a catalog vehicle although the class name does not start with its id.
DISPLAY_NAMES = {
    'm2a3 ifv': 'M2A3',
    'coyote reconnaissance vehicle': 'Coyote',
    'm1126 m2hb apc': 'M1126_CROWS_M2',
    'm-atv m2hb': 'MRAP_M2',
    'm-atv m2hb crows': 'MRAP_M2',
    'technical dshk': 'Technical_DShK',
    'armored technical dshk': 'Technical_DShK',
}
URAL_LOGISTICS = 'ural 375 logistics truck'
LOGISTICS_TRUCK = 'logistics truck'

# Vehicle types that are another kind of vehicle than the combat hull they are built on.
OTHER_ROLE_TYPES = ('AntiAir',)

# Class-name tokens that name another weapon than the one a display name says. The display name of such
# a blueprint is inherited from its parent ("M-ATV M2HB CROWS" on BP_MATV_CROWS_M240, whose turret and
# weapon are BP_CROWS_Turret_M240 and BP_CROWS_M240, "M240B CROWS"), so only the class name tells.
# It cancels a decision made by display name only: a class that starts with its catalog id is the same
# hull whatever its weapon (BP_RHIB_US_M240 is a RHIB, a boat stays a boat).
OTHER_WEAPON_TOKENS = ('m240',)

# Catalog class (VEHICLE_CLASSES of packages/db/src/schema/vehicle-catalog.ts) of a new catalog vehicle by
# the ESQVehicleType of the client. A type that is not listed stops the script: a new build needs a decision.
CLASS_BY_VEHICLE_TYPE = {
    'Tank': 'MBT', 'APC': 'APC', 'APCTracked': 'APC', 'IFV': 'IFV', 'IFVTracked': 'IFV',
    'Jeep': 'Recon', 'JeepAntiTank': 'Recon', 'JeepTransport': 'Transport', 'JeepLogistics': 'Logi',
    'TruckTransport': 'Transport', 'TruckLogistics': 'Logi', 'Boat': 'Boat',
    'AntiAirTracked': 'Other', 'TruckAntiAir': 'Other', 'Motorcycle': 'Other',
}
HELICOPTER_UI_DATA_PREFIX = 'Helicopter'

# The token that marks a turret pawn class.
TURRET_TOKEN = 'turret'


def family(blueprint_class, vehicle_type):
    """The catalog id whose tokens start the class name (BP_BTR80_RUS -> BTR80), or None."""
    if vehicle_type.startswith(OTHER_ROLE_TYPES):
        return None
    tokens = blueprint_class[3:].lower().split('_')
    best = None
    for catalog_id in CATALOG:
        own = catalog_id.lower().split('_')
        if tokens[:len(own)] != own:
            continue
        if best is None or len(own) > len(best.split('_')):
            best = catalog_id
    return best


def catalog_id_of(blueprint_class, display_name, vehicle_type):
    name = display_name.lower()
    if URAL_LOGISTICS in name:
        return 'Ural375'
    if name.endswith(LOGISTICS_TRUCK):
        return 'Logi_Truck'
    by_name = DISPLAY_NAMES.get(name)
    if by_name and any(token in OTHER_WEAPON_TOKENS for token in blueprint_class.lower().split('_')):
        by_name = None
    by_family = family(blueprint_class, vehicle_type)
    if by_name and by_family and by_name != by_family:
        raise SystemExit(f'{blueprint_class}: display name says {by_name}, class name says {by_family}')
    return by_name or by_family


def hull_of_turret(turret_class):
    """The class that remains when the one `turret` token is removed (BP_M1A2_Turret_Woodland -> BP_M1A2_Woodland), or None."""
    tokens = turret_class.split('_')
    positions = [i for i, token in enumerate(tokens) if token.lower() == TURRET_TOKEN]
    if len(positions) != 1:
        return None
    return '_'.join(tokens[:positions[0]] + tokens[positions[0] + 1:])


def is_vehicle(row):
    """A ground vehicle, boat or helicopter: it has a vehicle type or a helicopter UI asset; an emplacement has neither."""
    return bool(row['vehicle_type']) or row['static_ui_data'].startswith(HELICOPTER_UI_DATA_PREFIX)


def catalog_class_of(display_name, vehicle_type, static_ui_data):
    """The vehicle_catalog class of a new catalog vehicle."""
    if static_ui_data.startswith(HELICOPTER_UI_DATA_PREFIX):
        return 'Heli'
    if vehicle_type not in CLASS_BY_VEHICLE_TYPE:
        raise SystemExit(f'{display_name}: vehicle type {vehicle_type!r} has no catalog class')
    name = display_name.lower()
    if 'logistics' in name:
        return 'Logi'
    if vehicle_type == 'Jeep' and name.endswith(' transport'):
        return 'Transport'
    return CLASS_BY_VEHICLE_TYPE[vehicle_type]


def new_catalog_vehicles(rows, claimed):
    """The vehicles of the build that the 23 seeded ones do not claim: {asset id: (english name, class, [classes])}."""
    groups = {}
    for row in rows:
        if row['blueprint_class'] in claimed or not is_vehicle(row):
            continue
        groups.setdefault(row['display_name'].strip().lower(), []).append(row)
    vehicles = {}
    for members in groups.values():
        classes = sorted(m['blueprint_class'] for m in members)
        types = {m['vehicle_type'] for m in members}
        if len(types) != 1:
            raise SystemExit(f'{members[0]["display_name"]}: blueprints of one display name have the types {sorted(types)}')
        name = sorted(m['display_name'].strip() for m in members)[0]
        vehicles[tuple(classes)] = (name, catalog_class_of(name, members[0]['vehicle_type'], members[0]['static_ui_data']))
    result = {}
    for classes, (name, vehicle_class) in vehicles.items():
        asset_id = min((c[3:] for c in classes), key=lambda c: (len(c), c))
        if asset_id in CATALOG or asset_id in result:
            raise SystemExit(f'{asset_id}: asset id taken')
        result[asset_id] = (name, vehicle_class, list(classes))
    return result


def ts_key(blueprint_class):
    """The class as an object key: quoted when it is not a plain identifier (`BP_ACV-15`)."""
    return blueprint_class if re.fullmatch(r'[A-Za-z_$][A-Za-z0-9_$]*', blueprint_class) else f"'{blueprint_class}'"


def sql_text(value):
    return "'" + value.replace("'", "''") + "'"


def main(vehicles_path, turrets_path, output_path, migration_path):
    rows = list(csv.DictReader(open(vehicles_path, encoding='utf-8'), delimiter='\t'))
    table = {}
    for row in rows:
        catalog_id = catalog_id_of(row['blueprint_class'], row['display_name'], row['vehicle_type'])
        if catalog_id:
            table[row['blueprint_class']] = (catalog_id, row['display_name'])
    assert set(v[0] for v in table.values()) == set(CATALOG), set(CATALOG) - set(v[0] for v in table.values())

    added = new_catalog_vehicles(rows, set(table))
    names = {**CATALOG, **{asset_id: name for asset_id, (name, _, _) in added.items()}}
    for asset_id, (name, _, classes) in added.items():
        for blueprint_class in classes:
            display_name = next(r['display_name'] for r in rows if r['blueprint_class'] == blueprint_class)
            table[blueprint_class] = (asset_id, display_name)

    turret_classes = [line.strip() for line in open(turrets_path, encoding='utf-8') if line.strip()]
    turrets = {}
    unpaired = []
    for turret_class in turret_classes:
        hull = hull_of_turret(turret_class)
        if hull not in table:
            unpaired.append(turret_class)
            continue
        assert turret_class not in table, f'{turret_class} is a vehicle blueprint and a turret'
        turrets[turret_class] = (table[hull][0], hull)

    lines = []
    for catalog_id in [*CATALOG, *sorted(added, key=str.lower)]:
        members = sorted((c, d) for c, (i, d) in table.items() if i == catalog_id)
        lines.append(f'  // {catalog_id}: {names[catalog_id]}')
        for blueprint_class, display_name in members:
            lines.append(f"  {ts_key(blueprint_class)}: '{catalog_id}', // {display_name}")
        for turret_class, (_, hull) in sorted((c, v) for c, v in turrets.items() if v[0] == catalog_id):
            lines.append(f"  {ts_key(turret_class)}: '{catalog_id}', // turret of {hull}")
        lines.append('')
    body = '\n'.join(lines).rstrip('\n')
    header = HEADER % (len(rows), len(table), len(turret_classes), len(turrets))
    unpaired_lines = ''.join(f"  '{c}',\n" for c in sorted(unpaired))
    ui_data = {r['blueprint_class']: r['static_ui_data'] for r in rows if r['static_ui_data'] and r['blueprint_class'] in table}
    for turret_class, (_, hull) in turrets.items():
        if hull in ui_data:
            ui_data[turret_class] = ui_data[hull]
    ui_data_lines = ''.join(f"  {ts_key(c)}: '{d}',\n" for c, d in sorted(ui_data.items()))
    open(output_path, 'w', encoding='utf-8').write(
        header + body + '\n};\n' + UNPAIRED_HEADER + unpaired_lines + '];\n'
        + UI_DATA_HEADER % len(ui_data) + ui_data_lines + '};\n'
    )

    values = ',\n'.join(
        f'  ({sql_text(i)}, {sql_text(n)}, {sql_text(n)}, {sql_text(c)})'
        for i, (n, c, _) in sorted(added.items(), key=lambda item: item[0].lower())
    )
    open(migration_path, 'w', encoding='utf-8').write(MIGRATION_HEADER % len(added) + values + '\nON CONFLICT (asset_id) DO NOTHING;\n')
    print(f'{len(rows)} blueprints, {len(table)} in the table ({len(added)} new catalog vehicles); {len(turret_classes)} turret classes, {len(turrets)} in the table, {len(unpaired)} unpaired')


HEADER = """/**
 * Engine blueprint class of a vehicle to the `vehicle_catalog.asset_id` it stands for, for the
 * classes the log-ingest parser stores (`BP_BMP1_INS`, without `_C` and the instance number).
 *
 * Generated by `scripts/client-assets/vehicle_blueprints.py` from the data export of Squad build
 * 26005399 (%d vehicle blueprints, %d of them in this table; %d turret classes, %d of them in this
 * table) and checked in as data: the runtime never guesses a vehicle from a class name. The rules are
 * in docs/components/web/game-assets.md ("Vehicle ids and vehicle_catalog"). A class that is not here
 * is not a catalog vehicle (another hull, weapon or role); a class the game adds later is added by
 * running the script again.
 *
 * Each entry is `<stored class>: '<catalog id>'`. The comment is the display name of the game for a
 * vehicle blueprint, and `turret of <hull>` for a turret pawn, which has the hull's catalog id. The
 * first 23 catalog ids are the ones seeded by migration 0032; the others are added by the migration
 * `0170_vehicle_catalog_client_vehicles`, which the same script writes.
 */
export const VEHICLE_BLUEPRINT_CATALOG_IDS: Readonly<Record<string, string>> = {
"""

UI_DATA_HEADER = """
/**
 * Vehicle blueprint class of {@link VEHICLE_BLUEPRINT_CATALOG_IDS} (and turret pawn class, through its
 * hull) to the `StaticUIData` asset the blueprint names in the client build (%d classes): the data asset whose `MapIcon` is the symbol the game
 * draws for that vehicle on the map. The web UI shows that symbol when a vehicle itself is the cause of a
 * kill (a roadkill, a crash); docs/components/web/game-assets.md ("Matching rules", `vehicleCauseIconSrc`).
 */
export const VEHICLE_BLUEPRINT_UI_DATA: Readonly<Record<string, string>> = {
"""

UNPAIRED_HEADER = """
/**
 * Turret and seat pawn classes of the client build that no vehicle of {@link VEHICLE_BLUEPRINT_CATALOG_IDS}
 * claims (`BP_Tigr_Kord_Turret`: the hull `BP_Tigr_Kord` does not exist). They are pawns of a vehicle, so
 * the log-ingest parser keeps them as the vehicle a player sits in, but the catalog cannot tell which
 * vehicle they belong to.
 */
export const UNPAIRED_TURRET_CLASSES: readonly string[] = [
"""

MIGRATION_HEADER = """-- Vehicles of Squad client build 26005399 that vehicle_catalog lacked (the table has the 23 seeded by 0032).
-- Generated by scripts/client-assets/vehicle_blueprints.py from scripts/client-assets/data/vehicles.tsv
-- (docs/components/web/game-assets.md, "Vehicle ids and vehicle_catalog"); scripts/vehicle-blueprints.test.ts
-- fails when this file differs from the generator's output. %d rows: ground vehicles, boats and
-- helicopters, one per display name; emplacements, mortars and deployables are not vehicles. name_ru repeats
-- the English display name: the client has no Russian text, and an operator can set one with
-- PUT /api/v1/vehicle-catalog/:assetId.
--
-- Compatible with the previous release: it only adds rows. Insert-if-missing: a row an operator added or
-- edited under the same asset id is kept as it is. Re-runnable. To renumber when another migration takes
-- 0170: rename this file and its _journal.json entry and snapshot (docs/operations/migrations.md) and the
-- MIGRATION path in the generator.
INSERT INTO vehicle_catalog (asset_id, name_en, name_ru, vehicle_class) VALUES
"""

if __name__ == '__main__':
    DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data')
    arguments = sys.argv[1:]
    main(
        arguments[0] if len(arguments) > 0 else os.path.join(DATA, 'vehicles.tsv'),
        arguments[1] if len(arguments) > 1 else os.path.join(DATA, 'vehicle-turret-classes.txt'),
        arguments[2] if len(arguments) > 2 else OUTPUT,
        arguments[3] if len(arguments) > 3 else MIGRATION,
    )
