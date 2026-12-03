// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '@/test-support';
import GeoipIntegrationPage from './page';

const TEST_TIMEOUT_MS = 15_000;

function settings(overrides: Record<string, unknown> = {}) {
  return {
    account_id: '123456',
    license_key_configured: true,
    license_key_mask: '••••1234',
    enabled: true,
    db_present: true,
    last_refreshed_at: '2026-07-20T10:00:00.000Z',
    updated_at: '2026-07-20T10:00:00.000Z',
    ...overrides,
  };
}

function stubFetch(overrides: Record<string, unknown> = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return Promise.resolve(new Response(JSON.stringify(settings(overrides)), { status: 200 }));
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('GeoipIntegrationPage', () => {
  it(
    'shows the stored key and database state',
    async () => {
      stubFetch();
      render(<GeoipIntegrationPage />);

      expect(await screen.findByText('Ключ настроен')).toBeInTheDocument();
      expect(screen.getByText('база загружена')).toBeInTheDocument();
      expect(screen.getByLabelText('Account ID')).toHaveValue('123456');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'warns that the stored key downloads nothing while the database is missing (#161)',
    async () => {
      stubFetch({ db_present: false, last_refreshed_at: null });
      render(<GeoipIntegrationPage />);

      expect(await screen.findByText('База GeoLite2-City не загружена')).toBeInTheDocument();
      expect(screen.getByText(/панель пока не скачивает базу автоматически/i)).toBeInTheDocument();
      expect(screen.queryByText(/панель скачает базу/i)).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows no missing-database warning once the database is present',
    async () => {
      stubFetch();
      render(<GeoipIntegrationPage />);

      await screen.findByText('база загружена');
      expect(screen.queryByText('База GeoLite2-City не загружена')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a failed load with a retry action',
    async () => {
      const fn = vi.fn(() => Promise.resolve(new Response('{}', { status: 500 })));
      vi.stubGlobal('fetch', fn);
      render(<GeoipIntegrationPage />);

      await screen.findByText('Не удалось загрузить настройки GeoIP');
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
      await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the settings of the newest read when an older retry answers last',
    async () => {
      const slowRetry = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          reads += 1;
          if (reads === 1) return Promise.resolve(new Response('{}', { status: 500 }));
          if (reads === 2) return slowRetry.promise;
          return Promise.resolve(new Response(JSON.stringify(settings()), { status: 200 }));
        }),
      );
      render(<GeoipIntegrationPage />);

      const retry = await screen.findByRole('button', { name: 'Повторить' });
      fireEvent.click(retry);
      fireEvent.click(retry);
      expect(await screen.findByText('Ключ настроен')).toBeInTheDocument();
      slowRetry.resolve(
        new Response(JSON.stringify(settings({ license_key_configured: false })), { status: 200 }),
      );
      await act(async () => {});

      expect(screen.getByText('Ключ настроен')).toBeInTheDocument();
      expect(screen.queryByText('Ключ не настроен')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not report the failure of an older retry once a newer read succeeded',
    async () => {
      const slowRetry = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          reads += 1;
          if (reads === 1) return Promise.resolve(new Response('{}', { status: 500 }));
          if (reads === 2) return slowRetry.promise;
          return Promise.resolve(new Response(JSON.stringify(settings()), { status: 200 }));
        }),
      );
      render(<GeoipIntegrationPage />);

      const retry = await screen.findByRole('button', { name: 'Повторить' });
      fireEvent.click(retry);
      fireEvent.click(retry);
      await screen.findByText('Ключ настроен');
      slowRetry.resolve(new Response('{}', { status: 500 }));
      await act(async () => {});

      expect(screen.queryByText('Не удалось загрузить настройки GeoIP')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'disables Save (and never sends a PUT) while settings failed to load (#713)',
    async () => {
      const fn = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
        Promise.resolve(new Response('{}', { status: 500 })),
      );
      vi.stubGlobal('fetch', fn);
      render(<GeoipIntegrationPage />);

      await screen.findByText('Не удалось загрузить настройки GeoIP');
      const saveButton = screen.getByRole('button', { name: 'Сохранить' });
      expect(saveButton).toBeDisabled();

      fireEvent.click(saveButton);
      // Only the initial GET (and the reload it never triggered) should have
      // been made — no PUT slipped through a disabled button.
      expect(fn.mock.calls.filter((call) => call[1]?.method === 'PUT')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the key when the delete confirmation is cancelled',
    async () => {
      const calls = stubFetch();
      render(<GeoipIntegrationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Удалить ключ' }));
      const dialog = await screen.findByRole('dialog', { name: 'Удалить ключ MaxMind' });
      // «Отмена» носят и крестик окна, и кнопка подвала — нужна вторая.
      const cancels = within(dialog).getAllByRole('button', { name: 'Отмена' });
      fireEvent.click(cancels[cancels.length - 1] as HTMLElement);

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(calls.filter((call) => call.init?.method === 'PUT')).toHaveLength(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'clears the key only after the confirmation dialog is confirmed',
    async () => {
      const calls = stubFetch();
      render(<GeoipIntegrationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Удалить ключ' }));
      const dialog = await screen.findByRole('dialog', { name: 'Удалить ключ MaxMind' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить ключ' }));

      await waitFor(() => {
        const puts = calls.filter((call) => call.init?.method === 'PUT');
        expect(puts).toHaveLength(1);
        expect(JSON.parse(String(puts[0]?.init?.body))).toEqual({
          license_key: null,
          enabled: false,
        });
      });
      expect(await screen.findByText('Ключ удалён.')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'omits the license key from the payload when the field is left empty',
    async () => {
      const calls = stubFetch();
      render(<GeoipIntegrationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Сохранить' }));

      await waitFor(() => {
        const puts = calls.filter((call) => call.init?.method === 'PUT');
        expect(puts).toHaveLength(1);
        expect(JSON.parse(String(puts[0]?.init?.body))).toEqual({
          account_id: '123456',
          enabled: true,
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the typed Account ID when Повторить re-reads the status after a failed reload',
    async () => {
      let reads = 0;
      const fn = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          return Promise.resolve(new Response(JSON.stringify(settings()), { status: 200 }));
        }
        reads += 1;
        if (reads === 2) return Promise.resolve(new Response('{}', { status: 500 }));
        return Promise.resolve(new Response(JSON.stringify(settings()), { status: 200 }));
      });
      vi.stubGlobal('fetch', fn);
      render(<GeoipIntegrationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Сохранить' }));
      const retry = await screen.findByRole('button', { name: 'Повторить' });
      fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '999' } });
      fireEvent.click(retry);

      await waitFor(() => expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull());
      expect(screen.getByLabelText('Account ID')).toHaveValue('999');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text, not the raw status and code, when saving fails',
    async () => {
      const fn = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'PUT'
          ? Promise.resolve(new Response(JSON.stringify({ error: 'db_down' }), { status: 500 }))
          : Promise.resolve(new Response(JSON.stringify(settings()), { status: 200 })),
      );
      vi.stubGlobal('fetch', fn);
      render(<GeoipIntegrationPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Сохранить' }));

      expect(await screen.findByText(/Сервер вернул ошибку \(код 500\)/)).toBeInTheDocument();
      expect(screen.queryByText(/HTTP 500|db_down/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});
