// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MediaPublishingIntegrationPage from './page';

const TEST_TIMEOUT_MS = 15_000;

function status(overrides: Record<string, boolean> = {}) {
  return {
    youtube_configured: false,
    telegram_configured: false,
    release_local_file: false,
    ...overrides,
  };
}

const ENDPOINT = '/api/v1/integrations/media-publishing';

/**
 * Serves `GET /api/v1/me` with `me` and answers the media-publishing endpoint
 * with `responses` in order, so call order between the two does not matter.
 */
function stubApi(responses: Response[], me: unknown = { can_manage_media: true }) {
  const queue = [...responses];
  const impl = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input).endsWith('/api/v1/me')) {
      return Promise.resolve(new Response(JSON.stringify(me), { status: 200 }));
    }
    return Promise.resolve(queue.shift() ?? new Response(null, { status: 500 }));
  });
  vi.stubGlobal('fetch', impl);
  return impl;
}

/** The calls `stubApi` saw for the media-publishing endpoint, in order. */
function endpointCalls(impl: ReturnType<typeof stubApi>) {
  return impl.mock.calls.filter(([input]) => String(input).endsWith(ENDPOINT));
}

function stubFetch(httpStatus: number, body?: unknown) {
  const impl = vi.fn(() =>
    Promise.resolve(
      new Response(body !== undefined ? JSON.stringify(body) : null, { status: httpStatus }),
    ),
  );
  vi.stubGlobal('fetch', impl);
  return impl;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MediaPublishingIntegrationPage', () => {
  it(
    'reports both destinations as not configured on a bare deployment',
    async () => {
      stubFetch(200, status());
      render(<MediaPublishingIntegrationPage />);

      await screen.findByText('Публикация медиа');
      expect(screen.getAllByText('не настроено')).toHaveLength(2);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a configured destination',
    async () => {
      stubFetch(200, status({ telegram_configured: true }));
      render(<MediaPublishingIntegrationPage />);

      await screen.findByText('настроено');
      expect(screen.getByText('не настроено')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'never renders a credential value, only its presence',
    async () => {
      stubFetch(200, status({ youtube_configured: true, telegram_configured: true }));
      const { container } = render(<MediaPublishingIntegrationPage />);

      await screen.findAllByText('настроено');
      expect(container.textContent).not.toMatch(/TOKEN|SECRET|GOCSPX|[0-9]{6,}:[A-Za-z]/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reflects the stored release-local-file switch',
    async () => {
      stubFetch(200, status({ release_local_file: true }));
      render(<MediaPublishingIntegrationPage />);

      const toggle = await screen.findByRole('switch', {
        name: /Освобождать локальный файл/,
      });
      expect(toggle).toBeChecked();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'persists a change to the release-local-file switch',
    async () => {
      const fetchImpl = stubApi([
        new Response(JSON.stringify(status()), { status: 200 }),
        new Response(JSON.stringify(status({ release_local_file: true })), { status: 200 }),
      ]);
      render(<MediaPublishingIntegrationPage />);

      const toggle = await screen.findByRole('switch', {
        name: /Освобождать локальный файл/,
      });
      await vi.waitFor(() => expect(toggle).toBeEnabled());
      fireEvent.click(toggle);

      await vi.waitFor(() => expect(endpointCalls(fetchImpl)).toHaveLength(2));
      const [url, init] = endpointCalls(fetchImpl)[1] ?? [];
      expect(url).toBe('/api/v1/integrations/media-publishing');
      expect(init?.method).toBe('PATCH');
      expect(JSON.parse(String(init?.body))).toEqual({ release_local_file: true });
      await vi.waitFor(() => expect(toggle).toBeChecked());
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'surfaces a failed switch change and leaves the stored value showing',
    async () => {
      stubApi([
        new Response(JSON.stringify(status()), { status: 200 }),
        new Response(null, { status: 500 }),
      ]);
      render(<MediaPublishingIntegrationPage />);

      const toggle = await screen.findByRole('switch', {
        name: /Освобождать локальный файл/,
      });
      await vi.waitFor(() => expect(toggle).toBeEnabled());
      fireEvent.click(toggle);

      await screen.findByText(/Не удалось сохранить настройку/);
      expect(toggle).not.toBeChecked();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'locks the switch and explains the missing right once the API refuses with 403',
    async () => {
      stubApi([
        new Response(JSON.stringify(status()), { status: 200 }),
        new Response(JSON.stringify({ error: 'forbidden', required: 'can_manage_media' }), {
          status: 403,
        }),
      ]);
      render(<MediaPublishingIntegrationPage />);

      const toggle = await screen.findByRole('switch', {
        name: /Освобождать локальный файл/,
      });
      await vi.waitFor(() => expect(toggle).toBeEnabled());
      fireEvent.click(toggle);

      await screen.findByText('Недостаточно прав для изменения настройки');
      expect(toggle).toBeDisabled();
      expect(toggle).not.toBeChecked();
      expect(screen.queryByText(/Не удалось сохранить настройку/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'renders nothing when the caller has no panel access',
    async () => {
      stubFetch(403);
      const { container } = render(<MediaPublishingIntegrationPage />);

      await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'disables the switch up front, without a PATCH, when /me lacks can_manage_media (#157)',
    async () => {
      const fetchImpl = stubApi([new Response(JSON.stringify(status()), { status: 200 })], {
        can_manage_media: false,
      });
      render(<MediaPublishingIntegrationPage />);

      expect(await screen.findByText('Недостаточно прав для изменения настройки')).toBeVisible();
      const toggle = screen.getByRole('switch', { name: /Освобождать локальный файл/ });
      expect(toggle).toBeDisabled();
      fireEvent.click(toggle);
      expect(endpointCalls(fetchImpl)).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows an error state when the status request fails',
    async () => {
      stubFetch(500);
      render(<MediaPublishingIntegrationPage />);

      await screen.findByText(/Не удалось загрузить настройки публикации/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reloads the status when the error banner Повторить button is pressed',
    async () => {
      const fetchImpl = stubApi([
        new Response(null, { status: 500 }),
        new Response(JSON.stringify(status({ telegram_configured: true })), { status: 200 }),
      ]);
      render(<MediaPublishingIntegrationPage />);

      await screen.findByText(/Не удалось загрузить настройки публикации/);
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

      await screen.findByText('настроено');
      expect(screen.queryByText(/Не удалось загрузить настройки публикации/)).toBeNull();
      expect(endpointCalls(fetchImpl)).toHaveLength(2);
    },
    TEST_TIMEOUT_MS,
  );
});
