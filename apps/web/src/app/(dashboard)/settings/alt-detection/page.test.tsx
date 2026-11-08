// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '@/test-support';
import AltDetectionPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const SETTINGS = {
  weight_shared_ip: 40,
  weight_shared_name: 20,
  weight_young_account: 15,
  weight_steamid_proximity: 10,
  weight_coplay_overlap: 30,
  steamid_delta_threshold: 5000,
  medium_threshold: 40,
  high_threshold: 70,
  coplay_overlap_threshold_seconds: 36_000,
  updated_at: null,
  updated_by_player_id: null,
};

const IGNORED_IP = {
  id: 'ip-1',
  cidr: '10.0.0.0/24',
  note: 'офис',
  created_by: null,
  author_name: 'Админ',
  created_at: '2026-07-20T10:00:00.000Z',
};

function mockFetch(opts: { status?: number; canEdit?: boolean } = {}) {
  const status = opts.status ?? 200;
  const canEdit = opts.canEdit ?? true;
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, init });
    if (url.endsWith('/ignored-ips') && init?.method === 'POST') {
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 201 }));
    }
    if (url.includes('/ignored-ips/') && init?.method === 'DELETE') {
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    if (url.endsWith('/api/v1/settings/alt-detection') && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as Record<string, number>;
      return Promise.resolve(
        new Response(
          JSON.stringify({ ...SETTINGS, ...body, updated_at: '2026-07-21T10:00:00.000Z' }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith('/api/v1/settings/alt-detection')) {
      if (status !== 200) return Promise.resolve(new Response(null, { status }));
      return Promise.resolve(
        new Response(
          JSON.stringify({ settings: SETTINGS, ignored_ips: [IGNORED_IP], can_edit: canEdit }),
          { status: 200 },
        ),
      );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
  return { fn, calls };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AltDetectionPage', () => {
  it('is a valid React component', () => {
    expect(AltDetectionPage).toBeDefined();
    expect(typeof AltDetectionPage).toBe('function');
  });

  it(
    'renders the ignored networks and the scoring weights',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      expect(await screen.findByRole('heading', { name: 'Детектор альтов' })).toBeInTheDocument();
      expect(await screen.findByText('10.0.0.0/24')).toBeInTheDocument();
      expect(screen.getByLabelText('Вес: общий IP')).toHaveValue(40);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'deletes an ignored network only after the confirmation dialog is confirmed',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      await screen.findByText('10.0.0.0/24');

      fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));

      const dialog = await screen.findByRole('dialog', { name: 'Удалить исключение' });
      expect(dialog).toHaveTextContent('10.0.0.0/24');
      expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(false);

      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить исключение' }));

      await waitFor(() => {
        expect(calls.some((c) => c.init?.method === 'DELETE')).toBe(true);
      });
      expect(await screen.findByText('Исключение удалено.')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'saves the edited weights with a PUT of exactly the form fields',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      const weight = await screen.findByLabelText('Вес: общий IP');
      fireEvent.change(weight, { target: { value: '45' } });
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

      expect(await screen.findByText('Параметры сохранены.')).toBeInTheDocument();
      const put = calls.find((call) => call.init?.method === 'PUT');
      expect(put?.url).toBe('/api/v1/settings/alt-detection');
      expect(JSON.parse(String(put?.init?.body))).toEqual({
        weight_shared_ip: 45,
        weight_shared_name: 20,
        weight_young_account: 15,
        weight_steamid_proximity: 10,
        weight_coplay_overlap: 30,
        steamid_delta_threshold: 5000,
        medium_threshold: 40,
        high_threshold: 70,
        coplay_overlap_threshold_seconds: 36_000,
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'explains the missing permission instead of the settings form on 403',
    async () => {
      const { fn } = mockFetch({ status: 403 });
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      expect(await screen.findByText('Недостаточно прав')).toBeInTheDocument();
      expect(screen.queryByLabelText('Вес: общий IP')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  // Регрессия (#43, находка 334): изменения доступны только с правом
  // player:manage_alt_detection; без него страница только показывает настройки.
  it(
    'shows the settings read-only when the API reports can_edit=false',
    async () => {
      const { fn } = mockFetch({ canEdit: false });
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      await screen.findByText('10.0.0.0/24');

      expect(screen.getByText('Только просмотр')).toBeInTheDocument();
      expect(screen.getByLabelText('Вес: общий IP')).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Удалить' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Добавить' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps unsaved weight edits when an ignored network is added',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      const weight = await screen.findByLabelText('Вес: общий IP');
      fireEvent.change(weight, { target: { value: '55' } });

      fireEvent.change(screen.getByLabelText('IP или CIDR'), { target: { value: '10.1.0.0/24' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));

      expect(await screen.findByText('Исключение добавлено.')).toBeInTheDocument();
      expect(screen.getByLabelText('Вес: общий IP')).toHaveValue(55);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps unsaved weight edits when an ignored network is deleted',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      await screen.findByText('10.0.0.0/24');
      fireEvent.change(screen.getByLabelText('Вес: общий IP'), { target: { value: '55' } });

      fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));
      const dialog = await screen.findByRole('dialog', { name: 'Удалить исключение' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить исключение' }));

      expect(await screen.findByText('Исключение удалено.')).toBeInTheDocument();
      expect(screen.getByLabelText('Вес: общий IP')).toHaveValue(55);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the list of the newest reload when the reload of an earlier change answers last',
    async () => {
      const { fn } = mockFetch();
      const slowReload = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          if (!String(input).endsWith('/api/v1/settings/alt-detection') || init?.method) {
            return fn(input, init);
          }
          reads += 1;
          if (reads === 2) return slowReload.promise;
          if (reads === 3) {
            return Promise.resolve(
              new Response(
                JSON.stringify({ settings: SETTINGS, ignored_ips: [], can_edit: true }),
                { status: 200 },
              ),
            );
          }
          return fn(input, init);
        }),
      );
      render(<AltDetectionPage />);
      await screen.findByText('10.0.0.0/24');

      fireEvent.change(screen.getByLabelText('IP или CIDR'), { target: { value: '10.1.0.0/24' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
      await waitFor(() => expect(reads).toBe(2));
      fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));
      const dialog = await screen.findByRole('dialog', { name: 'Удалить исключение' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить исключение' }));
      await waitFor(() => expect(screen.queryByText('10.0.0.0/24')).toBeNull());
      slowReload.resolve(
        new Response(
          JSON.stringify({
            ignored_ips: [IGNORED_IP, { ...IGNORED_IP, id: 'ip-2', cidr: '10.1.0.0/24' }],
          }),
          { status: 200 },
        ),
      );
      await act(async () => {});

      expect(screen.queryByText('10.0.0.0/24')).toBeNull();
      expect(screen.queryByText('10.1.0.0/24')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not report the network failure of a reload of an earlier change once a newer one succeeded',
    async () => {
      const { fn } = mockFetch();
      const slowReload = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          if (!String(input).endsWith('/api/v1/settings/alt-detection') || init?.method) {
            return fn(input, init);
          }
          reads += 1;
          if (reads === 2) return slowReload.promise;
          return fn(input, init);
        }),
      );
      render(<AltDetectionPage />);
      await screen.findByText('10.0.0.0/24');

      fireEvent.change(screen.getByLabelText('IP или CIDR'), { target: { value: '10.1.0.0/24' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
      await waitFor(() => expect(reads).toBe(2));
      fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));
      const dialog = await screen.findByRole('dialog', { name: 'Удалить исключение' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить исключение' }));
      await screen.findByText('Исключение удалено.');
      slowReload.reject(new Error('offline'));
      await act(async () => {});

      expect(screen.queryByText(/Не удалось связаться с сервером/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a failed reload of the ignored networks after an addition',
    async () => {
      const { fn } = mockFetch();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).endsWith('/api/v1/settings/alt-detection') && !init?.method) {
            reads += 1;
            if (reads === 2) return Promise.resolve(new Response(null, { status: 500 }));
          }
          return fn(input, init);
        }),
      );
      render(<AltDetectionPage />);
      await screen.findByText('10.0.0.0/24');

      fireEvent.change(screen.getByLabelText('IP или CIDR'), { target: { value: '10.1.0.0/24' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));

      expect(await screen.findByText(/Сервер вернул ошибку \(код 500\)/)).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  describe('retrying a failed load twice', () => {
    function stubRetries() {
      const { fn } = mockFetch();
      const slowRetry = deferred<Response>();
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          reads += 1;
          if (reads === 1) return Promise.resolve(new Response(null, { status: 500 }));
          if (reads === 2) return slowRetry.promise;
          return fn(input, init);
        }),
      );
      return slowRetry;
    }

    it(
      'keeps the settings of the newest read when an older retry answers last',
      async () => {
        const slowRetry = stubRetries();
        render(<AltDetectionPage />);

        const retry = await screen.findByRole('button', { name: 'Повторить' });
        fireEvent.click(retry);
        fireEvent.click(retry);
        expect(await screen.findByLabelText('Вес: общий IP')).toHaveValue(40);
        slowRetry.resolve(
          new Response(
            JSON.stringify({
              settings: { ...SETTINGS, weight_shared_ip: 99 },
              ignored_ips: [],
              can_edit: true,
            }),
            { status: 200 },
          ),
        );
        await act(async () => {});

        expect(screen.getByLabelText('Вес: общий IP')).toHaveValue(40);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'does not report the failure of an older retry once a newer read succeeded',
      async () => {
        const slowRetry = stubRetries();
        render(<AltDetectionPage />);

        const retry = await screen.findByRole('button', { name: 'Повторить' });
        fireEvent.click(retry);
        fireEvent.click(retry);
        await screen.findByLabelText('Вес: общий IP');
        slowRetry.resolve(new Response(null, { status: 500 }));
        await act(async () => {});

        expect(screen.queryByText(/Сервер вернул ошибку/)).toBeNull();
      },
      TEST_TIMEOUT_MS,
    );
  });

  it(
    'lets a cleared weight be retyped without snapping to a default value',
    async () => {
      const { fn } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      const weight = await screen.findByLabelText('Вес: общий IP');

      fireEvent.change(weight, { target: { value: '' } });
      expect(weight).toHaveValue(null);
      fireEvent.change(weight, { target: { value: '2' } });
      fireEvent.change(weight, { target: { value: '20' } });

      expect(weight).toHaveValue(20);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to save a cleared weight instead of sending a made-up number',
    async () => {
      const { fn, calls } = mockFetch();
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);
      const weight = await screen.findByLabelText('Вес: общий IP');

      fireEvent.change(weight, { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

      expect(
        await screen.findByText(/должно быть неотрицательным целым числом/),
      ).toBeInTheDocument();
      expect(calls.some((c) => c.init?.method === 'PUT')).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text, not the raw status and code, when a call fails',
    async () => {
      const { fn } = mockFetch({ status: 500 });
      vi.stubGlobal('fetch', fn);
      render(<AltDetectionPage />);

      expect(await screen.findByText(/Сервер вернул ошибку \(код 500\)/)).toBeInTheDocument();
      expect(screen.queryByText(/HTTP 500/)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});
