// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GameAssetIcon } from './GameAssetIcon';

afterEach(cleanup);

describe('GameAssetIcon', () => {
  it('renders a weapon icon as a decorative, lazy image with a fixed size', () => {
    const { container } = render(<GameAssetIcon kind="weapon" asset="BP_AK74M_C" />);
    const image = container.querySelector('img');

    expect(image).toHaveAttribute('src', '/weapons/ak74m.webp');
    expect(image).toHaveAttribute('alt', '');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(image).toHaveAttribute('width', '32');
    expect(image).toHaveAttribute('height', '16');
  });

  it('resolves a vehicle through its catalog class', () => {
    const { container } = render(<GameAssetIcon kind="vehicle" asset="BTR80" vehicleClass="APC" />);
    const image = container.querySelector('img');

    expect(image).toHaveAttribute('src', '/vehicles/map_apc.webp');
    expect(image).toHaveAttribute('alt', '');
    expect(image).toHaveAttribute('width', '20');
    expect(image).toHaveAttribute('height', '20');
  });

  it('renders nothing for an asset without an icon', () => {
    const weapon = render(<GameAssetIcon kind="weapon" asset="BP_Soldier_RU_Medic" />);
    expect(weapon.container).toBeEmptyDOMElement();

    const vehicle = render(<GameAssetIcon kind="vehicle" asset="BP_Mystery_C" />);
    expect(vehicle.container).toBeEmptyDOMElement();
  });
});
