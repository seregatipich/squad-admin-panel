// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import SetupPage from './page';

const TEST_TIMEOUT_MS = 15_000;

/** Ни один сценарий здесь не доводит до `window.location`: jsdom туда не умеет. */
function stubStatus(status: { setup_completed: boolean; first_owner_claimed: boolean }) {
  const fetchMock = vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify(status), { status: 200 })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SetupPage', () => {
  it(
    'shows the retry banner when the status endpoint answers with an error',
    async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.resolve(new Response('{"error":"boom"}', { status: 500 }))),
      );
      render(<SetupPage />);

      expect(await screen.findByText('Не удалось загрузить статус.')).toBeInTheDocument();
      expect(screen.queryByText(/Войдите через Steam/)).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'asks for the organization name once the first owner is claimed',
    async () => {
      stubStatus({ setup_completed: false, first_owner_claimed: true });
      render(<SetupPage />);

      const field = await screen.findByLabelText(/Название организации/);
      const submit = screen.getByRole('button', { name: 'Завершить настройку' });
      expect(submit).toBeDisabled();

      fireEvent.change(field, { target: { value: 'Мой Squad-сервер' } });
      expect(submit).toBeEnabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'asks for the setup code before offering the Steam sign-in while nobody has claimed ownership',
    async () => {
      const fetchMock = stubStatus({ setup_completed: false, first_owner_claimed: false });
      render(<SetupPage />);

      const field = await screen.findByLabelText(/Код настройки/);
      // Без кода входа через Steam нет: первый вошедший больше не становится Owner сам.
      expect(screen.queryByRole('link', { name: 'Войти через Steam' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Завершить настройку' })).toBeNull();
      const submit = screen.getByRole('button', { name: 'Подтвердить код' });
      expect(submit).toBeDisabled();

      fetchMock.mockImplementationOnce(() =>
        Promise.resolve(new Response('{"ok":true}', { status: 200 })),
      );
      fireEvent.change(field, { target: { value: 'secret-setup-token' } });
      fireEvent.click(submit);

      const link = await screen.findByRole('link', { name: 'Войти через Steam' });
      // Полная навигация документа, а не маршрутизатор: это начало OpenID-обмена.
      expect(link).toHaveAttribute('href', '/api/v1/auth/steam/login');
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/v1/setup/claim-token',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ token: 'secret-setup-token' }),
        }),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the Steam sign-in hidden and explains a wrong setup code',
    async () => {
      const fetchMock = stubStatus({ setup_completed: false, first_owner_claimed: false });
      render(<SetupPage />);
      const field = await screen.findByLabelText(/Код настройки/);

      fetchMock.mockImplementationOnce(() =>
        Promise.resolve(new Response('{"error":"invalid_setup_token"}', { status: 403 })),
      );
      fireEvent.change(field, { target: { value: 'wrong' } });
      fireEvent.click(screen.getByRole('button', { name: 'Подтвердить код' }));

      expect(await screen.findByText('Неверный код настройки.')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Войти через Steam' })).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'tells the operator when the server has no PANEL_SETUP_TOKEN',
    async () => {
      const fetchMock = stubStatus({ setup_completed: false, first_owner_claimed: false });
      render(<SetupPage />);
      const field = await screen.findByLabelText(/Код настройки/);

      fetchMock.mockImplementationOnce(() =>
        Promise.resolve(new Response('{"error":"setup_token_not_configured"}', { status: 503 })),
      );
      fireEvent.change(field, { target: { value: 'anything' } });
      fireEvent.click(screen.getByRole('button', { name: 'Подтвердить код' }));

      expect(await screen.findByText(/не задан PANEL_SETUP_TOKEN/)).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a failed status request and retries it on demand',
    async () => {
      const fetchMock = vi.fn(() => Promise.reject(new Error('offline')));
      vi.stubGlobal('fetch', fetchMock);
      render(<SetupPage />);

      expect(await screen.findByText('Не удалось загрузить статус.')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/v1/setup/status',
        expect.objectContaining({ cache: 'no-store' }),
      );
    },
    TEST_TIMEOUT_MS,
  );
});
