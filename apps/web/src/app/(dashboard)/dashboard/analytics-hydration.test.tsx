// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

// Regression: the overview must not embed a render-time `new Date()` into a link. The rolling
// window is resolved after mount, so the server render only carries the preset drill-down.
describe('dashboard analytics href is hydration-safe', () => {
  it('AnalyticsPanel server render omits the clock-derived from/to', async () => {
    const { AnalyticsPanel } = await import('./analytics-panel');
    const html = renderToStaticMarkup(<AnalyticsPanel servers={[]} />);
    expect(html).not.toContain('/api/v1/analytics/dashboard?format=csv');
    expect(html).not.toContain('from=');
    expect(html).toContain('/statistics?days=7');
    expect(html).not.toContain('>CSV<');
    expect(html).not.toContain('>JSON<');
  });
});
