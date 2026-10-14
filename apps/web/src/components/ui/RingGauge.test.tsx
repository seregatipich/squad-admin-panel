// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RingGauge, ringTone } from './RingGauge';

afterEach(cleanup);

describe('ringTone', () => {
  it.each([
    [0, 'accent'],
    [74.9, 'accent'],
    [75, 'warn'],
    [94.9, 'warn'],
    [95, 'crit'],
    [120, 'crit'],
  ])('uses the default thresholds for %s%%', (pct, tone) => {
    expect(ringTone(pct)).toBe(tone);
  });

  it('honours the caller thresholds', () => {
    expect(ringTone(60, 50, 80)).toBe('warn');
    expect(ringTone(80, 50, 80)).toBe('crit');
  });
});

describe('RingGauge', () => {
  function arc(container: HTMLElement): SVGCircleElement {
    const circles = container.querySelectorAll('circle');
    return circles[1] as SVGCircleElement;
  }

  it('is a single labelled image', () => {
    render(<RingGauge pct={42} label="Заполнено 42 из 100 слотов" />);

    expect(screen.getByRole('img', { name: 'Заполнено 42 из 100 слотов' })).toBeInTheDocument();
  });

  it('draws the arc in proportion to the fill', () => {
    const { container } = render(<RingGauge pct={25} size={56} thickness={6} label="x" />);
    const circumference = 2 * Math.PI * ((56 - 6) / 2);

    expect(Number(arc(container).getAttribute('stroke-dashoffset'))).toBeCloseTo(
      circumference * 0.75,
      5,
    );
  });

  it('clamps values outside 0..100 and treats NaN as empty', () => {
    const full = render(<RingGauge pct={250} label="x" />);
    expect(Number(arc(full.container).getAttribute('stroke-dashoffset'))).toBeCloseTo(0, 5);
    full.unmount();

    const empty = render(<RingGauge pct={-10} label="x" />);
    const circumference = Number(arc(empty.container).getAttribute('stroke-dasharray'));
    expect(Number(arc(empty.container).getAttribute('stroke-dashoffset'))).toBeCloseTo(
      circumference,
      5,
    );
    empty.unmount();

    const nan = render(<RingGauge pct={Number.NaN} label="x" />);
    expect(Number(arc(nan.container).getAttribute('stroke-dashoffset'))).toBeCloseTo(
      circumference,
      5,
    );
  });

  it('colours the arc by tone with a static class Tailwind can see', () => {
    const { container } = render(<RingGauge pct={50} tone="crit" label="x" />);

    expect(arc(container)).toHaveClass('stroke-crit');
  });

  it('shows the centre caption without exposing it to assistive tech twice', () => {
    render(
      <RingGauge pct={50} label="Заполнено 50 из 100">
        50%
      </RingGauge>,
    );

    expect(screen.getByText('50%')).toHaveAttribute('aria-hidden', 'true');
  });
});
