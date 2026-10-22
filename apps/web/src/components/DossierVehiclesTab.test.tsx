// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DossierVehiclesTab } from './DossierVehiclesTab';
import {
  DAMAGE_UNAVAILABLE_HINT,
  type DossierVehicle,
  type DossierVehicleKill,
  LIFETIME_ONLY_NOTE,
  VEHICLE_UNCATALOGUED_HINT,
} from './dossier';

afterEach(cleanup);

const BRADLEY: DossierVehicle = {
  vehicle_asset_id: 'BP_Bradley_C',
  name_en: 'Bradley',
  name_ru: 'Брэдли',
  vehicle_class: 'ifv',
  unlocalized: false,
  kills: 12,
  damage: 3400,
};

const UNKNOWN_VEHICLE: DossierVehicle = {
  vehicle_asset_id: 'BP_Mystery_C',
  name_en: null,
  name_ru: null,
  vehicle_class: null,
  unlocalized: true,
  kills: 1,
  damage: null,
};

const KILL: DossierVehicleKill = {
  victim_vehicle_asset_id: 'BP_BTR80_C',
  name_en: 'BTR-80',
  name_ru: null,
  vehicle_class: 'apc',
  unlocalized: false,
  weapon: 'BP_Rocket_C',
  destroyed_count: 4,
};

describe('DossierVehiclesTab', () => {
  it('explains the absence of any vehicle data', () => {
    render(<DossierVehiclesTab vehicles={[]} vehicleKills={[]} />);

    expect(screen.getByText('Нет данных по технике.')).toBeInTheDocument();
  });

  it('shows the Russian name of a catalogued vehicle and keeps the asset id in the tooltip', () => {
    render(<DossierVehiclesTab vehicles={[BRADLEY]} vehicleKills={[]} />);

    expect(screen.getByTitle('BP_Bradley_C')).toHaveTextContent('Брэдли');
    expect(screen.getByText(LIFETIME_ONLY_NOTE)).toBeInTheDocument();
  });

  it('shows the raw asset id and a catalogue hint for an uncatalogued vehicle', () => {
    render(<DossierVehiclesTab vehicles={[UNKNOWN_VEHICLE]} vehicleKills={[]} />);

    expect(screen.getByTitle(VEHICLE_UNCATALOGUED_HINT)).toHaveTextContent('BP_Mystery_C');
  });

  it('shows a dash with a hint for damage the source does not carry', () => {
    render(<DossierVehiclesTab vehicles={[BRADLEY, UNKNOWN_VEHICLE]} vehicleKills={[]} />);

    expect(screen.getByTitle(DAMAGE_UNAVAILABLE_HINT)).toHaveTextContent('—');
    expect(screen.getByText('3 400')).toBeInTheDocument();
  });

  it('falls back to the English name when there is no Russian one', () => {
    render(<DossierVehiclesTab vehicles={[]} vehicleKills={[KILL]} />);

    expect(screen.getByTitle('BP_BTR80_C')).toHaveTextContent('BTR-80');
  });

  it('shows only the sections that have rows', () => {
    const { rerender } = render(<DossierVehiclesTab vehicles={[BRADLEY]} vehicleKills={[]} />);
    expect(screen.getByRole('heading', { name: 'На технике' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Уничтожено' })).not.toBeInTheDocument();

    rerender(<DossierVehiclesTab vehicles={[]} vehicleKills={[KILL]} />);
    expect(screen.queryByRole('heading', { name: 'На технике' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Уничтожено' })).toBeInTheDocument();
    expect(screen.getByText('BP_Rocket_C')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
  });

  it('picks the vehicle icon by catalog class and keeps the name as text', () => {
    const wheeledApc: DossierVehicle = {
      ...BRADLEY,
      vehicle_asset_id: 'BTR80',
      vehicle_class: 'APC',
    };
    const trackedIfv: DossierVehicle = {
      ...BRADLEY,
      vehicle_asset_id: 'M2A3',
      vehicle_class: 'IFV',
    };
    const unknown: DossierVehicle = { ...UNKNOWN_VEHICLE, vehicle_asset_id: 'BP_Mystery_C' };
    render(<DossierVehiclesTab vehicles={[wheeledApc, trackedIfv, unknown]} vehicleKills={[]} />);
    const rows = screen.getAllByRole('row').slice(1);

    expect(rows[0]?.querySelector('img')).toHaveAttribute('src', '/vehicles/map_apc.webp');
    expect(rows[1]?.querySelector('img')).toHaveAttribute('src', '/vehicles/map_trackedifv.webp');
    expect(rows[2]?.querySelector('img')).toBeNull();
    expect(rows[0]?.querySelector('img')).toHaveAttribute('alt', '');
    expect(within(rows[0] as HTMLElement).getByText('Брэдли')).toBeInTheDocument();
  });

  it('picks the per-vehicle icon through the catalog id when the stored id is an engine class name (#171)', () => {
    const bmp1: DossierVehicle = {
      vehicle_asset_id: 'BP_BMP1_INS',
      catalog_asset_id: 'BMP1',
      name_en: 'BMP-1',
      name_ru: 'БМП-1',
      vehicle_class: 'IFV',
      unlocalized: false,
      kills: 3,
      damage: null,
    };
    render(<DossierVehiclesTab vehicles={[bmp1]} vehicleKills={[]} />);

    const row = screen.getAllByRole('row')[1];
    expect(row?.querySelector('img')).toHaveAttribute('src', '/vehicles/map_trackedifv.webp');
    expect(screen.getByTitle('BP_BMP1_INS')).toHaveTextContent('БМП-1');
  });

  it('shows icons in the destroyed-vehicles table for both the vehicle and the weapon', () => {
    const kill: DossierVehicleKill = {
      ...KILL,
      victim_vehicle_asset_id: 'T72B3',
      vehicle_class: 'MBT',
      weapon: 'BP_RPG26_Rocket_Proj2',
    };
    render(<DossierVehiclesTab vehicles={[]} vehicleKills={[kill]} />);
    const icons = screen.getAllByRole('row')[1]?.querySelectorAll('img');

    expect(icons).toHaveLength(2);
    expect(icons?.[0]).toHaveAttribute('src', '/vehicles/map_tank.webp');
    expect(icons?.[1]).toHaveAttribute('src', '/weapons/rpg26.webp');
  });
});
