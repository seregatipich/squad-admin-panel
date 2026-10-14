// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MarkTypeIcon } from './MarkTypeIcon';

afterEach(cleanup);

function svgMarkup(icon: string): string {
  const { container, unmount } = render(<MarkTypeIcon icon={icon} />);
  const markup = container.innerHTML;
  unmount();
  return markup;
}

describe('MarkTypeIcon', () => {
  const known = [
    'scan-eye',
    'crosshair',
    'gauge',
    'boxes',
    'refresh-cw',
    'skull',
    'file-warning',
    'message-square-warning',
  ];

  it.each(known)('draws a glyph for the %s slug', (slug) => {
    expect(svgMarkup(slug)).toContain('<svg');
  });

  it('gives every known slug a glyph different from the fallback flag', () => {
    const fallback = svgMarkup('slug-from-the-future');
    for (const slug of known) {
      expect(svgMarkup(slug), slug).not.toBe(fallback);
    }
  });

  it('falls back to the flag for a slug added after the front end shipped', () => {
    expect(svgMarkup('slug-from-the-future')).toBe(svgMarkup('another-new-slug'));
  });

  it('passes icon props to the glyph', () => {
    const { container } = render(<MarkTypeIcon icon="skull" className="size-6" />);

    expect(container.querySelector('svg')).toHaveClass('size-6');
  });
});
