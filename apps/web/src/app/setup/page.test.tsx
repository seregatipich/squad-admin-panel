// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/document-navigation', () => ({ navigateDocument: vi.fn() }));

import { navigateDocument } from '@/lib/document-navigation';
import SetupPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const errorBody = (code: string) =>
  JSON.stringify({ code, message: 'm', details: null, request_id: null });

function stubClaim(answer: () => Promise<Response>) {
  const fetchMock = vi.fn((_input: RequestInfo | URL) => answer());
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function submitToken(value: string) {
  const input = await screen.findByLabelText(/Код настройки/);
  await waitFor(() => expect(input).not.toBeDisabled());
  fireEvent.change(input, { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Подтвердить код' }));
}

beforeEach(() => {
  vi.mocked(navigateDocument).mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SetupPage', () => {
  it(
    'keeps the submit button disabled until a token is typed',
    async () => {
      stubClaim(async () => new Response(null, { status: 204 }));
      render(<SetupPage />);
      const button = screen.getByRole('button', { name: 'Подтвердить код' });
      expect(button).toBeDisabled();
      const input = screen.getByLabelText(/Код настройки/);
      await waitFor(() => expect(input).not.toBeDisabled());
      expect(input).toHaveAttribute('type', 'password');
      expect(input).toHaveAttribute('autocomplete', 'off');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'posts the token in the body, then goes to the Steam login on 204',
    async () => {
      const fetchMock = stubClaim(async () => new Response(null, { status: 204 }));
      render(<SetupPage />);

      await submitToken('the-setup-token');

      expect(await screen.findByText('Код принят')).toBeInTheDocument();
      await waitFor(() =>
        expect(navigateDocument).toHaveBeenCalledWith('/api/v1/auth/steam/login'),
      );
      const request = fetchMock.mock.calls[0]?.[0];
      expect(request).toBeInstanceOf(Request);
      const sent = request as Request;
      expect(sent.method).toBe('POST');
      expect(sent.url).toMatch(/\/api\/v1\/setup\/claim-token$/);
      expect(sent.url).not.toContain('the-setup-token');
      expect(await sent.json()).toEqual({ token: 'the-setup-token' });
      expect(screen.getByRole('link', { name: 'Войти через Steam' })).toHaveAttribute(
        'href',
        '/api/v1/auth/steam/login',
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'explains a 404: wrong token or the owner is already assigned',
    async () => {
      stubClaim(async () => new Response(errorBody('route_not_found'), { status: 404 }));
      render(<SetupPage />);

      await submitToken('wrong');

      expect(
        await screen.findByText('Код не подошёл, или владелец уже назначен'),
      ).toBeInTheDocument();
      expect(screen.getByText('Код не подошёл')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Ко входу' })).toHaveAttribute('href', '/login');
      expect(navigateDocument).not.toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows a retryable warning when the network fails',
    async () => {
      stubClaim(async () => {
        throw new TypeError('fetch failed');
      });
      render(<SetupPage />);

      await submitToken('token');

      expect(await screen.findByText('Сервер панели не ответил')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Подтвердить код' })).not.toBeDisabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the rate limit',
    async () => {
      stubClaim(async () => new Response(errorBody('rate_limited'), { status: 429 }));
      render(<SetupPage />);
      await submitToken('token');
      expect(await screen.findByText('Слишком много попыток')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows an unexpected status',
    async () => {
      stubClaim(async () => new Response(errorBody('internal'), { status: 500 }));
      render(<SetupPage />);
      await submitToken('token');
      expect(await screen.findByText('Не удалось проверить код')).toBeInTheDocument();
      expect(screen.getByText(/500/)).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );
});
