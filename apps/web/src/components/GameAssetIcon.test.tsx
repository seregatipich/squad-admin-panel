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

  it('draws the family glyph for a weapon class without an icon of its own', () => {
    const { container } = render(<GameAssetIcon kind="weapon" asset="BP_QBZ191_Holo" />);
    const glyph = container.querySelector('svg');

    expect(container.querySelector('img')).toBeNull();
    expect(glyph).toHaveAttribute('data-weapon-family', 'rifle');
    expect(glyph).toHaveAttribute('aria-hidden', 'true');
    expect(glyph).toHaveAttribute('width', '32');
    expect(glyph).toHaveAttribute('height', '16');
    expect(glyph?.parentElement).toHaveAttribute('title', 'Общий значок: винтовка');
    expect(container.textContent).toBe('');
  });

  it('prefers the icon of the weapon over the family glyph', () => {
    const { container } = render(<GameAssetIcon kind="weapon" asset="BP_AK74M_C" />);

    expect(container.querySelector('img')).not.toBeNull();
    expect(container.querySelector('svg')).toBeNull();
  });

  it('renders nothing for a weapon without an icon or a family', () => {
    const pawn = render(<GameAssetIcon kind="weapon" asset="BP_Soldier_RU_Medic" />);
    expect(pawn.container).toBeEmptyDOMElement();

    const unknown = render(<GameAssetIcon kind="weapon" asset="BP_TW_338_SWS" />);
    expect(unknown.container).toBeEmptyDOMElement();

    const missing = render(<GameAssetIcon kind="weapon" asset={null} />);
    expect(missing.container).toBeEmptyDOMElement();
  });

  it('renders nothing for a vehicle without an icon, whatever its name looks like', () => {
    const gun = render(<GameAssetIcon kind="vehicle" asset="BP_M256A1_coax" />);
    expect(gun.container).toBeEmptyDOMElement();

    const vehicle = render(<GameAssetIcon kind="vehicle" asset="BP_Mystery_C" />);
    expect(vehicle.container).toBeEmptyDOMElement();
  });
});
