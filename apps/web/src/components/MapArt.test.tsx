// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MapArt } from './MapArt';

afterEach(cleanup);

describe('MapArt', () => {
  // `role="img"` makes every descendant presentational, which hid the map name
  // and status overlaid on the artwork from assistive technology.
  it('keeps the overlaid caption in the accessibility tree', () => {
    render(
      <a href="/servers/s1">
        <MapArt map="Yehorivka_RAAS_v1">
          <p>Yehorivka</p>
        </MapArt>
      </a>,
    );

    expect(screen.getByRole('link')).toHaveAccessibleName('Yehorivka');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('hides the decorative landscape from assistive technology', () => {
    const { container } = render(<MapArt map={null} />);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('shows the map preview as a decorative, lazy image over the landscape', () => {
    const { container } = render(<MapArt map="Gorodok_RAAS_v1" />);
    const image = container.querySelector('img');

    expect(image).toHaveAttribute('src', '/maps/Gorodok.webp');
    expect(image).toHaveAttribute('alt', '');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('keeps only the landscape for a map without a preview', () => {
    const { container } = render(<MapArt map="Harju_RAAS_v1" />);

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });
});
