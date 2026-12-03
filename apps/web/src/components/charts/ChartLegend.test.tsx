// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ChartLegend } from './ChartLegend';

describe('ChartLegend', () => {
  afterEach(cleanup);

  it('names every series and hides the swatches from screen readers', () => {
    const { container } = render(
      <ChartLegend
        payload={[
          { value: 'AAS', color: '#111111', type: 'square' },
          { value: 'RAAS', color: '#222222', type: 'square' },
        ]}
      />,
    );
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['AAS', 'RAAS']);
    expect(container.innerHTML).not.toMatch(/legend icon/);
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  });

  it('renders nothing without series', () => {
    const { container } = render(<ChartLegend payload={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
