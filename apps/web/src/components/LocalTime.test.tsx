// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A vitest worker cannot move its own time zone (`process.env.TZ` is ignored
// there), so the formatter is replaced by a marker that names the zone it was
// asked for: no zone means the viewer's own.
vi.mock('@/components/ui', () => ({
  formatAbsolute: (value: string, _locale: string, timeZone?: string) =>
    Number.isNaN(Date.parse(value)) ? null : `${timeZone ?? 'viewer'}:${value}`,
}));

import { LocalTime } from './LocalTime';

const INSTANT = '2026-07-01T23:30:00.000Z';

afterEach(cleanup);

describe('LocalTime', () => {
  it("shows the viewer's local time with the UTC instant in the tooltip", () => {
    render(<LocalTime value={INSTANT} />);

    const time = screen.getByText(`viewer:${INSTANT}`);
    expect(time.tagName).toBe('TIME');
    expect(time).toHaveAttribute('dateTime', INSTANT);
    expect(time).toHaveAttribute('title', `UTC:${INSTANT} UTC`);
  });

  it('prints UTC in the server render, which has no viewer time zone', () => {
    const html = renderToString(<LocalTime value={INSTANT} />);

    expect(html).toContain(`>UTC:${INSTANT}<`);
    expect(html).not.toContain('viewer:');
  });

  it('falls back to a dash for an unparsable value', () => {
    render(<LocalTime value="not-a-date" />);

    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
