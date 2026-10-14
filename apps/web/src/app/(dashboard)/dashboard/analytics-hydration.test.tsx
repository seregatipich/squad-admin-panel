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

// Regression: the analytics/votes CSV export links must not embed a render-time `new Date()`; the
// range is resolved after mount, so SSR carries no CSV link (a disabled button) until the first load.
describe('dashboard CSV export href is hydration-safe', () => {
  it('AnalyticsPanel server render omits the clock-derived from/to', async () => {
    const { AnalyticsPanel } = await import('./analytics-panel');
    const html = renderToStaticMarkup(<AnalyticsPanel servers={[]} />);
    expect(html).not.toContain('/api/v1/analytics/dashboard?format=csv');
    expect(html).not.toContain('from=');
  });

  it('VoteAnalyticsPanel server render omits the clock-derived from/to', async () => {
    const { VoteAnalyticsPanel } = await import('./vote-analytics-panel');
    const html = renderToStaticMarkup(<VoteAnalyticsPanel servers={[]} />);
    expect(html).not.toContain('/api/v1/analytics/votes?format=csv');
    expect(html).not.toContain('from=');
  });
});
