// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DossierWeaponsTab } from './DossierWeaponsTab';
import { DAMAGE_UNAVAILABLE_HINT, type DossierWeapon, LIFETIME_ONLY_NOTE } from './dossier';

afterEach(cleanup);

function weapon(overrides: Partial<DossierWeapon>): DossierWeapon {
  return {
    weapon: 'BP_M4',
    kills: 10,
    teamkills: 0,
    damage: null,
    shots_events: 100,
    last_used_at: null,
    ...overrides,
  };
}

/** Weapon names in table order, header row skipped. */
function weaponOrder(): string[] {
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0]?.textContent ?? '');
}

describe('DossierWeaponsTab', () => {
  it('explains an empty weapon list', () => {
    render(<DossierWeaponsTab weapons={[]} weaponsTotal={0} />);

    expect(screen.getByText('Нет данных по оружию.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('says how many of all weapons are shown and that the data is lifetime-only', () => {
    render(<DossierWeaponsTab weapons={[weapon({})]} weaponsTotal={37} />);

    expect(screen.getByText('Показано 1 из 37')).toBeInTheDocument();
    expect(screen.getByText(LIFETIME_ONLY_NOTE)).toBeInTheDocument();
  });

  it('sorts by kills, using the shot count as a tiebreak', () => {
    render(
      <DossierWeaponsTab
        weapons={[
          weapon({ weapon: 'A', kills: 5, shots_events: 10 }),
          weapon({ weapon: 'B', kills: 9, shots_events: 1 }),
          weapon({ weapon: 'C', kills: 5, shots_events: 50 }),
        ]}
        weaponsTotal={3}
      />,
    );

    expect(weaponOrder()).toEqual(['B', 'C', 'A']);
  });

  it('keeps the damage column unsortable while no weapon carries damage', () => {
    render(<DossierWeaponsTab weapons={[weapon({})]} weaponsTotal={1} />);

    expect(screen.queryByRole('button', { name: /Урон/ })).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Урон' })).toBeInTheDocument();
  });

  it('shows a dash with a hint for a missing damage value, never a zero', () => {
    render(<DossierWeaponsTab weapons={[weapon({})]} weaponsTotal={1} />);

    expect(screen.getByTitle(DAMAGE_UNAVAILABLE_HINT)).toHaveTextContent('—');
  });

  it('sorts by damage once the column is sortable, with missing values last', () => {
    render(
      <DossierWeaponsTab
        weapons={[
          weapon({ weapon: 'NoDamage', kills: 99, damage: null }),
          weapon({ weapon: 'Low', kills: 1, damage: 100 }),
          weapon({ weapon: 'High', kills: 2, damage: 5000 }),
        ]}
        weaponsTotal={3}
      />,
    );
    expect(weaponOrder()).toEqual(['NoDamage', 'High', 'Low']);

    fireEvent.click(screen.getByRole('button', { name: /Урон/ }));

    expect(weaponOrder()).toEqual(['High', 'Low', 'NoDamage']);
    expect(screen.getByText('5 000')).toBeInTheDocument();
  });

  it('returns to the kills order from the kills header', () => {
    render(
      <DossierWeaponsTab
        weapons={[
          weapon({ weapon: 'Low', kills: 1, damage: 9000 }),
          weapon({ weapon: 'High', kills: 8, damage: 100 }),
        ]}
        weaponsTotal={2}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Урон/ }));
    expect(weaponOrder()).toEqual(['Low', 'High']);

    fireEvent.click(screen.getByRole('button', { name: /Убийства/ }));

    expect(weaponOrder()).toEqual(['High', 'Low']);
  });

  it('puts a decorative icon before the name of a weapon that has one', () => {
    render(
      <DossierWeaponsTab
        weapons={[weapon({ weapon: 'BP_AK74M' }), weapon({ weapon: 'BP_Soldier_RU_Medic' })]}
        weaponsTotal={2}
      />,
    );
    const [withIcon, withoutIcon] = screen.getAllByRole('row').slice(1);

    expect(withIcon?.querySelector('img')).toHaveAttribute('src', '/weapons/ak74m.webp');
    expect(withIcon?.querySelector('img')).toHaveAttribute('alt', '');
    expect(within(withIcon as HTMLElement).getByText('BP_AK74M')).toBeInTheDocument();
    expect(withoutIcon?.querySelector('img')).toBeNull();
    expect(within(withoutIcon as HTMLElement).getByText('BP_Soldier_RU_Medic')).toBeInTheDocument();
  });
});
