// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import SettingsLayout from './layout';

afterEach(cleanup);

describe('SettingsLayout', () => {
  it('gives the pages the reading width, aligned left after the settings navigator', () => {
    // §3: настройки — `reading`. Раздел раньше стоял на `wide`, и строка
    // «подпись … значение» растягивалась через весь монитор. Спека редизайна §1.5: по левому
    // краю после навигатора, а не по центру — содержимое не прыгает между страницами.
    const { container } = render(<SettingsLayout>{<p>содержимое</p>}</SettingsLayout>);
    const content = container.querySelector('[data-slot="settings-content"]');
    expect(content).toHaveClass('max-w-3xl');
    expect(content).not.toHaveClass('mx-auto');
    expect(content?.className).not.toContain('max-w-6xl');
    expect(screen.getByRole('navigation', { name: 'Разделы настроек' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Все настройки' })).toHaveAttribute(
      'href',
      '/settings',
    );
  });

  it('renders the page inside that width rather than beside it', () => {
    const { container, getByText } = render(<SettingsLayout>{<p>содержимое</p>}</SettingsLayout>);
    expect(container.querySelector('[data-slot="settings-content"]')).toContainElement(
      getByText('содержимое'),
    );
  });
});
