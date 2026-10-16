// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DailyBarsChart } from './DailyBarsChart';

interface Day {
  day: string;
  seconds: number;
}

const DAYS: Day[] = [
  { day: '2026-07-01', seconds: 3600 },
  { day: '2026-07-02', seconds: 7200 },
  { day: '2026-07-03', seconds: 0 },
];

function renderChart(days: Day[] = DAYS) {
  return render(
    <DailyBarsChart
      days={days}
      ariaLabel="График онлайна"
      segmentsOf={(day) => [{ seconds: day.seconds, fill: 'currentColor' }]}
      readout={(active) =>
        active ? (
          <span>{`${active.day}: ${active.seconds / 3600} ч`}</span>
        ) : (
          <span>Наведите на столбец</span>
        )
      }
    />,
  );
}

const slider = () => screen.getByRole('slider', { name: 'График онлайна' });
const tooltip = () => screen.queryByRole('tooltip');

afterEach(cleanup);

describe('DailyBarsChart accessibility', () => {
  it('is one named keyboard stop whose range is the days', () => {
    renderChart();
    expect(slider()).toHaveAttribute('tabindex', '0');
    expect(slider()).toHaveAttribute('aria-valuemin', '1');
    expect(slider()).toHaveAttribute('aria-valuemax', '3');
    expect(slider()).toHaveAttribute('aria-orientation', 'horizontal');
  });

  it('shows only the hint, and no tooltip, until a day is chosen', () => {
    renderChart();
    expect(tooltip()).toBeNull();
    expect(screen.getByText('Наведите на столбец')).toBeInTheDocument();
    expect(slider()).not.toHaveAttribute('aria-describedby');
  });

  it('keyboard focus shows the tooltip for the newest day and links it to the chart', async () => {
    renderChart();
    await userEvent.setup().tab();

    expect(slider()).toHaveFocus();
    expect(tooltip()).toHaveTextContent('2026-07-03: 0 ч');
    expect(slider()).toHaveAttribute('aria-describedby', tooltip()?.id);
    expect(slider()).toHaveAttribute('aria-valuenow', '3');
    expect(slider()).toHaveAttribute('aria-valuetext', '2026-07-03');
  });

  it('arrows, Home and End move between days and stop at the ends', async () => {
    renderChart();
    const user = userEvent.setup();
    await user.tab();

    await user.keyboard('{ArrowLeft}');
    expect(tooltip()).toHaveTextContent('2026-07-02: 2 ч');
    expect(slider()).toHaveAttribute('aria-valuetext', '2026-07-02');

    await user.keyboard('{Home}');
    expect(tooltip()).toHaveTextContent('2026-07-01: 1 ч');
    await user.keyboard('{ArrowLeft}');
    expect(tooltip()).toHaveTextContent('2026-07-01: 1 ч');

    await user.keyboard('{ArrowRight}');
    expect(tooltip()).toHaveTextContent('2026-07-02: 2 ч');
    await user.keyboard('{End}');
    expect(tooltip()).toHaveTextContent('2026-07-03: 0 ч');
    await user.keyboard('{ArrowRight}');
    expect(tooltip()).toHaveTextContent('2026-07-03: 0 ч');
  });

  it('Escape dismisses the tooltip without leaving the chart, and an arrow brings it back', async () => {
    renderChart();
    const user = userEvent.setup();
    await user.tab();
    expect(tooltip()).not.toBeNull();

    await user.keyboard('{Escape}');
    expect(tooltip()).toBeNull();
    expect(slider()).toHaveFocus();
    expect(slider()).not.toHaveAttribute('aria-describedby');

    await user.keyboard('{ArrowLeft}');
    expect(tooltip()).not.toBeNull();
  });

  it('leaving the chart with Tab hides the tooltip', async () => {
    renderChart();
    const user = userEvent.setup();
    await user.tab();
    await user.tab();
    expect(tooltip()).toBeNull();
  });

  it('keys the chart does not use are left alone', async () => {
    renderChart();
    await userEvent.setup().tab();
    expect(fireEvent.keyDown(slider(), { key: 'a' })).toBe(true);
    expect(fireEvent.keyDown(slider(), { key: 'ArrowLeft' })).toBe(false);
  });

  it('draws nothing focusable for an empty period', () => {
    renderChart([]);
    expect(screen.queryByRole('slider')).toBeNull();
  });
});

describe('DailyBarsChart pointer', () => {
  function hover(clientX: number) {
    const svg = document.querySelector('svg') as SVGSVGElement;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 720,
      top: 0,
      height: 200,
      right: 720,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerMove(svg, { clientX });
    return svg;
  }

  it('shows the tooltip for the day under the pointer and hides it when the pointer leaves', () => {
    renderChart();
    // The plot starts at x=34 and each of the three days is 226 wide.
    const svg = hover(34 + 226 + 10);
    expect(tooltip()).toHaveTextContent('2026-07-02: 2 ч');

    fireEvent.pointerLeave(svg);
    expect(tooltip()).toBeNull();
  });

  it('ignores the pointer over the axis margin', () => {
    renderChart();
    hover(10);
    expect(tooltip()).toBeNull();
  });

  it('a hovering pointer wins over the keyboard day until it leaves', async () => {
    renderChart();
    await userEvent.setup().tab();
    expect(tooltip()).toHaveTextContent('2026-07-03');

    const svg = hover(34 + 10);
    expect(tooltip()).toHaveTextContent('2026-07-01');

    fireEvent.pointerLeave(svg);
    expect(tooltip()).toHaveTextContent('2026-07-03');
  });
});
