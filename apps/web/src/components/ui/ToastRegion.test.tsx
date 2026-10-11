// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastRegion } from './ToastRegion';

afterEach(cleanup);

describe('ToastRegion', () => {
  it('is a persistent polite live region even before any toast arrives', () => {
    const { container } = render(<ToastRegion>{null}</ToastRegion>);
    expect(container.firstElementChild).toHaveAttribute('aria-live', 'polite');
  });

  it('keeps the same live region when a toast appears inside it', () => {
    const { container, rerender } = render(<ToastRegion>{null}</ToastRegion>);
    const region = container.firstElementChild;
    rerender(
      <ToastRegion>
        <p>Сохранено</p>
      </ToastRegion>,
    );
    expect(container.firstElementChild).toBe(region);
    expect(screen.getByText('Сохранено')).toBeInTheDocument();
  });
});
