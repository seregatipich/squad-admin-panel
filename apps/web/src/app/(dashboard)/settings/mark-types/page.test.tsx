// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkTypesPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const MARK_TYPE = {
  id: 1,
  slug: 'ghost_peek',
  label_en: 'Ghost peek',
  label_ru: 'Гост-пик',
  icon: 'scan-eye',
  severity: 3,
  is_active: true,
  sort_order: 1,
};

function mockFetch(opts: { permissions?: string[]; types?: unknown[] } = {}) {
  const permissions = opts.permissions ?? ['role:edit'];
  const types = opts.types ?? [MARK_TYPE];
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/v1/me')) {
      return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
    }
    if (url.includes('/api/v1/mark-types')) {
      return Promise.resolve(new Response(JSON.stringify(types), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

/** Создание — в листе «Новый тип метки» (§2.G): открыть его и вернуть сам лист. */
async function openCreateSheet() {
  fireEvent.click(await screen.findByRole('button', { name: 'Создать тип' }));
  return screen.findByRole('dialog');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MarkTypesPage', () => {
  it('is a valid React component', () => {
    expect(MarkTypesPage).toBeDefined();
    expect(typeof MarkTypesPage).toBe('function');
  });

  it(
    'renders the taxonomy table first and opens creation in a sheet for an editor',
    async () => {
      vi.stubGlobal('fetch', mockFetch());
      render(<MarkTypesPage />);
      expect(await screen.findByRole('heading', { name: 'Типы меток' })).toBeInTheDocument();
      expect(await screen.findByText('ghost_peek')).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Идентификатор' })).toBeInTheDocument();
      // Формы над списком больше нет (§1 п.5): поля появляются только в листе.
      expect(screen.queryByLabelText('Идентификатор (лат.)')).toBeNull();
      // Изменение — в меню «⋯» строки (ревью B4).
      expect(screen.getByRole('button', { name: 'Действия: ghost_peek' })).toBeInTheDocument();
      const sheet = await openCreateSheet();
      expect(within(sheet).getByLabelText('Идентификатор (лат.)')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the active state as a Switch that sends the same is_active PATCH (Ж1)',
    async () => {
      const fetchMock = mockFetch();
      vi.stubGlobal('fetch', fetchMock);
      render(<MarkTypesPage />);
      const toggle = await screen.findByRole('switch', { name: 'Тип «Гост-пик» активен' });
      expect(toggle).toHaveAttribute('aria-checked', 'true');
      fireEvent.click(toggle);
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith(
          expect.stringContaining('/api/v1/mark-types/1'),
          expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ is_active: false }) }),
        ),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the Switch read-only without role:edit',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ permissions: [] }));
      render(<MarkTypesPage />);
      expect(await screen.findByRole('switch', { name: 'Тип «Гост-пик» активен' })).toBeDisabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'leaves the content width to the settings layout instead of nesting a wide container (#715)',
    async () => {
      vi.stubGlobal('fetch', mockFetch());
      const { container } = render(<MarkTypesPage />);
      await screen.findByText('ghost_peek');

      expect(container.querySelector('.max-w-6xl')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the empty state and hides mutating controls without role:edit',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ permissions: [], types: [] }));
      render(<MarkTypesPage />);
      expect(await screen.findByText('Типов пока нет')).toBeInTheDocument();
      expect(screen.queryByLabelText('Идентификатор (лат.)')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Создать тип' })).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  describe('operator feedback and reordering', () => {
    const SECOND_TYPE = { ...MARK_TYPE, id: 2, slug: 'aim_assist', label_ru: 'Аим', sort_order: 2 };

    /** Mock router whose mutating calls can be failed or delayed per test. */
    function mockEditableFetch(handlers: {
      reorder?: () => Promise<Response>;
      typesAfterFirstLoad?: () => Promise<Response>;
      create?: () => Promise<Response>;
    }) {
      let typeLoads = 0;
      return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: ['role:edit'] }), { status: 200 }),
          );
        }
        if (url.endsWith('/mark-types/reorder') && method === 'PATCH') {
          return handlers.reorder
            ? handlers.reorder()
            : Promise.resolve(new Response('{}', { status: 200 }));
        }
        if (url.endsWith('/api/v1/mark-types') && method === 'POST') {
          return handlers.create
            ? handlers.create()
            : Promise.resolve(new Response('{}', { status: 201 }));
        }
        if (url.includes('/api/v1/mark-types')) {
          typeLoads += 1;
          if (typeLoads > 1 && handlers.typesAfterFirstLoad) return handlers.typesAfterFirstLoad();
          return Promise.resolve(
            new Response(JSON.stringify([MARK_TYPE, SECOND_TYPE]), { status: 200 }),
          );
        }
        return Promise.reject(new Error(`unexpected fetch: ${url}`));
      });
    }

    it(
      'shows local validation errors without a reload button (#719)',
      async () => {
        vi.stubGlobal('fetch', mockEditableFetch({}));
        render(<MarkTypesPage />);
        await screen.findByText('ghost_peek');
        const sheet = await openCreateSheet();
        fireEvent.click(within(sheet).getByRole('button', { name: 'Создать тип' }));

        expect(await within(sheet).findByText(/Идентификатор: 2–40 символов/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
        expect(screen.queryByText('Не удалось выполнить запрос')).toBeNull();
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'reports server failures in Russian without HTTP jargon as the only text (#719)',
      async () => {
        vi.stubGlobal(
          'fetch',
          mockEditableFetch({ create: () => Promise.resolve(new Response('{}', { status: 400 })) }),
        );
        render(<MarkTypesPage />);
        await screen.findByText('ghost_peek');
        const sheet = await openCreateSheet();
        fireEvent.change(within(sheet).getByLabelText('Идентификатор (лат.)'), {
          target: { value: 'new_type' },
        });
        fireEvent.change(within(sheet).getByLabelText('Название (EN)'), {
          target: { value: 'New' },
        });
        fireEvent.change(within(sheet).getByLabelText('Название (RU)'), {
          target: { value: 'Новый' },
        });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Создать тип' }));

        // The status code is set apart from the reason (design spec §1.6).
        expect(await screen.findByText('Запрос не выполнен.')).toBeInTheDocument();
        expect(screen.getByText('HTTP 400')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'keeps the success message when only the list reload fails after a mutation (#714)',
      async () => {
        vi.stubGlobal(
          'fetch',
          mockEditableFetch({
            typesAfterFirstLoad: () => Promise.reject(new TypeError('offline')),
          }),
        );
        render(<MarkTypesPage />);
        await screen.findByText('ghost_peek');
        const sheet = await openCreateSheet();
        fireEvent.change(within(sheet).getByLabelText('Идентификатор (лат.)'), {
          target: { value: 'new_type' },
        });
        fireEvent.change(within(sheet).getByLabelText('Название (EN)'), {
          target: { value: 'New' },
        });
        fireEvent.change(within(sheet).getByLabelText('Название (RU)'), {
          target: { value: 'Новый' },
        });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Создать тип' }));

        expect(
          await screen.findByText(/Тип метки создан.*Список не удалось обновить/),
        ).toBeInTheDocument();
        expect(screen.queryByText('Не удалось выполнить запрос')).toBeNull();
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'moves a type with the keyboard-accessible Ниже button (#720)',
      async () => {
        const fetchMock = mockEditableFetch({});
        vi.stubGlobal('fetch', fetchMock);
        render(<MarkTypesPage />);
        await screen.findByText('ghost_peek');
        expect(screen.getAllByRole('button', { name: 'Выше' })[0]).toBeDisabled();

        fireEvent.click(screen.getAllByRole('button', { name: 'Ниже' })[0] as HTMLElement);

        await waitFor(() => {
          const reorderCall = fetchMock.mock.calls.find((call) =>
            String(call[0]).endsWith('/mark-types/reorder'),
          );
          expect(JSON.parse(String(reorderCall?.[1]?.body))).toEqual({ ordered_ids: [2, 1] });
        });
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'keeps the saved order and reports a stale list when the reload after a reorder fails',
      async () => {
        vi.stubGlobal(
          'fetch',
          mockEditableFetch({
            typesAfterFirstLoad: () => Promise.resolve(new Response('{}', { status: 500 })),
          }),
        );
        render(<MarkTypesPage />);
        await screen.findByText('ghost_peek');

        fireEvent.click(screen.getAllByRole('button', { name: 'Ниже' })[0] as HTMLElement);

        expect(
          await screen.findByText(/Порядок сохранён\. Список не удалось обновить/),
        ).toBeInTheDocument();
        const slugs = screen
          .getAllByRole('row')
          .slice(1)
          .map((row) => row.textContent ?? '');
        expect(slugs[0]).toContain('aim_assist');
        expect(slugs[1]).toContain('ghost_peek');
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'ignores a second move while the order is being saved (#716)',
      async () => {
        let release: (r: Response) => void = () => {};
        const fetchMock = mockEditableFetch({
          reorder: () =>
            new Promise<Response>((resolve) => {
              release = resolve;
            }),
        });
        vi.stubGlobal('fetch', fetchMock);
        render(<MarkTypesPage />);
        await screen.findByText('ghost_peek');

        fireEvent.click(screen.getAllByRole('button', { name: 'Ниже' })[0] as HTMLElement);
        await waitFor(() =>
          expect(screen.getAllByRole('button', { name: 'Выше' })[1]).toBeDisabled(),
        );
        fireEvent.click(screen.getAllByRole('button', { name: 'Выше' })[1] as HTMLElement);
        release(new Response('{}', { status: 200 }));

        await waitFor(() =>
          expect(
            fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/mark-types/reorder')),
          ).toHaveLength(1),
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'offers one ordering mechanism: no drag handle and no draggable rows (Ж1)',
      async () => {
        vi.stubGlobal('fetch', mockEditableFetch({}));
        render(<MarkTypesPage />);
        await screen.findByText('ghost_peek');

        expect(screen.queryByText('⠿')).toBeNull();
        for (const row of screen.getAllByRole('row')) {
          expect(row).not.toHaveAttribute('draggable');
        }
      },
      TEST_TIMEOUT_MS,
    );
  });
});
