// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MAIN_CONTENT_ID, SkipToContent } from './SkipToContent';

afterEach(cleanup);

describe('SkipToContent', () => {
  it('links to the main landmark with a Russian label', () => {
    render(<SkipToContent />);

    const link = screen.getByRole('link', { name: 'Перейти к содержимому' });
    expect(link).toHaveAttribute('href', `#${MAIN_CONTENT_ID}`);
  });

  it('is hidden until it receives focus', () => {
    render(<SkipToContent />);

    expect(screen.getByRole('link')).toHaveClass('sr-only', 'focus:not-sr-only');
  });
});
