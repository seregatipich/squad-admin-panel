// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Spinner } from './Spinner';

afterEach(cleanup);

describe('Spinner', () => {
  it('is decorative: hidden from assistive tech and not focusable', () => {
    const { container } = render(<Spinner />);
    const svg = container.querySelector('svg');

    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
  });

  it('keeps its width so neighbouring text does not reflow', () => {
    const { container } = render(<Spinner />);

    expect(container.querySelector('svg')).toHaveClass('size-3.5', 'shrink-0', 'animate-spin');
  });

  it('appends a caller class', () => {
    const { container } = render(<Spinner className="text-accent" />);

    expect(container.querySelector('svg')).toHaveClass('animate-spin', 'text-accent');
  });
});
