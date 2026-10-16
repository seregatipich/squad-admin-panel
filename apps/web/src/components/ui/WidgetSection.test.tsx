// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WidgetSection } from './WidgetSection';

function renderWidget(id = 'server-1-map') {
  return render(
    <WidgetSection panelId={id} title="Карта и матч">
      <p>содержимое</p>
    </WidgetSection>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WidgetSection', () => {
  it('starts open with the content visible', () => {
    renderWidget();
    expect(screen.getByRole('button', { name: /карта и матч/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('содержимое')).toBeTruthy();
  });

  it('folds on click, hides the content and remembers it for the next visit', () => {
    const view = renderWidget();
    fireEvent.click(screen.getByRole('button', { name: /карта и матч/i }));

    expect(screen.queryByText('содержимое')).toBeNull();
    expect(screen.getByRole('button', { name: /карта и матч/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(localStorage.getItem('sq-widget:server-1-map')).toBe('1');

    view.unmount();
    renderWidget();
    expect(screen.queryByText('содержимое')).toBeNull();
  });

  it('unfolds again and stores the open state', () => {
    localStorage.setItem('sq-widget:server-1-map', '1');
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: /карта и матч/i }));

    expect(screen.getByText('содержимое')).toBeTruthy();
    expect(localStorage.getItem('sq-widget:server-1-map')).toBe('0');
  });

  it('keeps panels with different ids independent', () => {
    localStorage.setItem('sq-widget:server-1-map', '1');
    renderWidget('server-1-chat');
    expect(screen.getByText('содержимое')).toBeTruthy();
  });

  it('folds a second mounted copy of the same panel too (shared state)', () => {
    render(
      <>
        <WidgetSection panelId="shared" title="Первая">
          <p>первая</p>
        </WidgetSection>
        <WidgetSection panelId="shared" title="Вторая">
          <p>вторая</p>
        </WidgetSection>
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: /первая/i }));
    expect(screen.queryByText('первая')).toBeNull();
    expect(screen.queryByText('вторая')).toBeNull();
  });

  it('stays open and does not throw when localStorage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: /карта и матч/i }));
    expect(screen.getByText('содержимое')).toBeTruthy();
  });
});
