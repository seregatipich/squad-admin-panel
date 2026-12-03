// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/document-navigation', () => ({ navigateDocument: vi.fn() }));

import { notifyAuthFailure } from '@/lib/auth-failure';
import { navigateDocument } from '@/lib/document-navigation';
import { consumeReturnTo } from '@/lib/return-to';
import { AuthFailureHandler } from './AuthFailureHandler';

beforeEach(() => {
  vi.mocked(navigateDocument).mockClear();
  window.history.replaceState(null, '', '/servers/abc?tab=events');
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe('AuthFailureHandler', () => {
  it('sends a 401 to /login with this page as next', () => {
    render(<AuthFailureHandler />);
    act(() => notifyAuthFailure({ kind: 'unauthenticated' }));
    expect(navigateDocument).toHaveBeenCalledWith('/login?next=%2Fservers%2Fabc%3Ftab%3Devents');
  });

  it('offers a fresh Steam login on 403 reauth_required and comes back here', async () => {
    render(<AuthFailureHandler />);
    act(() => notifyAuthFailure({ kind: 'reauth_required' }));

    expect(await screen.findByText('Нужен повторный вход')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Войти через Steam' }));

    expect(navigateDocument).toHaveBeenCalledWith('/api/v1/auth/steam/login');
    expect(consumeReturnTo()).toBe('/servers/abc?tab=events');
  });

  it('closes the dialog on cancel without navigating', async () => {
    render(<AuthFailureHandler />);
    act(() => notifyAuthFailure({ kind: 'reauth_required' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Отмена' }));
    expect(navigateDocument).not.toHaveBeenCalled();
  });
});
