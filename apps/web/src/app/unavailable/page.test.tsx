// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

import UnavailablePage from './page';

afterEach(cleanup);

describe('UnavailablePage', () => {
  it('says the service is down, offers a retry and a way to the login', () => {
    render(<UnavailablePage />);
    expect(screen.getByText('Сервис недоступен')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ко входу' })).toHaveAttribute('href', '/login');
  });

  it('retries by re-entering the panel root', async () => {
    render(<UnavailablePage />);
    screen.getByRole('button', { name: 'Повторить' }).click();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
  });
});
