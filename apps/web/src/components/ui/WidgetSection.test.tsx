// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WidgetSection } from './WidgetSection';

/**
 * The collapse flag must round-trip through localStorage: '1' means collapsed.
 * The inverted read (=== '0') this guards against silently reopened panels
 * after a reload and re-collapsed panels an operator had re-expanded.
 */

const ID = 'test-widget';
const STORAGE_KEY = `sq-widget:${ID}`;

function renderSection() {
  return render(
    <WidgetSection id={ID} title="Логи">
      <div data-testid="widget-body">body</div>
    </WidgetSection>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('WidgetSection persistence', () => {
  it('starts open and collapses on toggle', () => {
    renderSection();
    expect(screen.getByTestId('widget-body')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Логи' }));
    expect(screen.queryByTestId('widget-body')).not.toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('1');
  });

  it('remounts collapsed after the operator collapsed it', () => {
    const first = renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Логи' }));
    first.unmount();

    renderSection();
    expect(screen.queryByTestId('widget-body')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Логи' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('remounts expanded after collapse → expand → reload', () => {
    const first = renderSection();
    const button = screen.getByRole('button', { name: 'Логи' });
    fireEvent.click(button); // collapse -> '1'
    fireEvent.click(button); // expand   -> '0'
    first.unmount();

    renderSection();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('0');
    expect(screen.getByTestId('widget-body')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Логи' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps each id independent', () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Логи' }));

    render(
      // biome-ignore lint/correctness/useUniqueElementIds: id is the localStorage key, not a DOM id
      <WidgetSection id="other-widget" title="Чат">
        <div data-testid="other-body">other</div>
      </WidgetSection>,
    );
    expect(screen.getByTestId('other-body')).toBeInTheDocument();
  });
});
