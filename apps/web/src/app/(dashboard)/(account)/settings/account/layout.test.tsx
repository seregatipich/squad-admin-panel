// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AccountLayout from './layout';

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/account',
  useRouter: () => ({ push: vi.fn() }),
}));

afterEach(cleanup);

describe('AccountLayout', () => {
  it('shows the settings navigator with «Аккаунт» current, keeping the page width', () => {
    const { container } = render(
      <AccountLayout>
        <p>содержимое</p>
      </AccountLayout>,
    );
    const nav = screen.getByRole('navigation', { name: 'Разделы настроек' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Аккаунт' })).toHaveAttribute('aria-current', 'page');
    const content = container.querySelector('[data-slot="settings-content"]');
    expect(content).toContainElement(screen.getByText('содержимое'));
    expect(content).not.toHaveClass('max-w-3xl');
    // Селект раздела для телефона — тот же, что у остальных страниц настроек.
    expect(screen.getByRole('combobox', { name: 'Раздел настроек' })).toHaveValue(
      '/settings/account',
    );
  });
});
