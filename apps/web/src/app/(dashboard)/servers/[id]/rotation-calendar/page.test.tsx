// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RotationCalendarPage from './page';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.includes('/rotation-schedule')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [],
              history: [],
              profiles: [],
              warnings: {},
              can_edit: true,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ rows: [{ name: 'Yehorivka RAAS v11' }] }), { status: 200 }),
      );
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RotationCalendarPage', () => {
  it('renders the calendar and weekly profile planner for changemap users', async () => {
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });

    expect(await screen.findByTestId('rotation-calendar-grid')).toBeInTheDocument();
    expect(screen.getByTestId('rotation-profiles')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Добавить смену ротации' })).toHaveLength(7);
    expect(screen.getByRole('button', { name: 'Добавить профиль' })).toBeInTheDocument();
  });

  it('renders read-only mode without edit controls', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/rotation-schedule')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                entries: [],
                history: [],
                profiles: [{ name: 'Default', weekday: null, layers: ['Yehorivka RAAS v11'] }],
                warnings: {},
                can_edit: false,
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ rows: [{ name: 'Yehorivka RAAS v11' }] }), { status: 200 }),
        );
      }),
    );
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
    expect(
      await screen.findByText('Только просмотр — нужна squad-привилегия changemap.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Добавить профиль' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Название профиля')).toBeDisabled();
  });

  it('creates, edits, toggles, removes entries and saves profile changes', async () => {
    const entryDate = new Date();
    entryDate.setUTCHours(12, 0, 0, 0);
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/rotation-schedule') && init?.method) {
        return Promise.resolve(new Response(JSON.stringify({ warnings: [] }), { status: 200 }));
      }
      if (url.includes('/rotation-schedule')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [
                {
                  id: 'entry-1',
                  scheduled_at: entryDate.toISOString(),
                  layer: 'Yehorivka RAAS v11',
                  mode: 'force_change',
                  enabled: true,
                },
              ],
              history: [
                {
                  id: 'match-1',
                  started_at: entryDate.toISOString(),
                  layer: 'Mutaha AAS v1',
                  map: null,
                },
              ],
              profiles: [{ name: 'Weekday', weekday: 1, layers: ['Yehorivka RAAS v11'] }],
              warnings: { 'entry-1': [{ type: 'overlap', message: 'Есть пересечение' }] },
              can_edit: true,
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/rotation-profiles')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ rows: [{ name: 'Yehorivka RAAS v11' }] }), { status: 200 }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
    expect(await screen.findByText(/Есть пересечение/)).toBeInTheDocument();
    expect(screen.getByText(/Mutaha AAS v1/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Yehorivka RAAS v11/ }));
    expect(await screen.findByText('Изменить смену')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/servers/server-1/rotation-schedule/entry-1',
        expect.objectContaining({ method: 'PATCH' }),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'выключить' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true),
    );
    const entryDeleteButton = screen.getAllByRole('button', { name: 'удалить' })[0];
    if (!entryDeleteButton) throw new Error('entry delete button not found');
    fireEvent.click(entryDeleteButton);
    await waitFor(() => expect(screen.getByText('Запись удалена')).toBeInTheDocument());

    const addEntryButton = screen.getAllByRole('button', { name: 'Добавить смену ротации' })[0];
    if (!addEntryButton) throw new Error('add entry button not found');
    fireEvent.click(addEntryButton);
    expect(await screen.findByText('Новая смена')).toBeInTheDocument();
    // The default time sits on a day of the current week, which may be past.
    fireEvent.change(screen.getByLabelText('Время (UTC)'), {
      target: { value: '2099-01-01T10:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(screen.getByText('Запись создана')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Добавить профиль' }));
    expect(screen.getAllByLabelText('Название профиля')).toHaveLength(2);
    const firstProfileInput = screen.getAllByLabelText('Название профиля')[0];
    if (!firstProfileInput) throw new Error('profile input not found');
    fireEvent.change(firstProfileInput, {
      target: { value: 'Updated' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить профили' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/servers/server-1/rotation-profiles',
        expect.objectContaining({ method: 'PUT' }),
      ),
    );
    const profileSection = screen.getByTestId('rotation-profiles');
    fireEvent.change(within(profileSection).getByLabelText('День профиля'), {
      target: { value: 'default' },
    });
    const profileDeleteButton = within(profileSection).getByRole('button', { name: 'удалить' });
    fireEvent.click(profileDeleteButton);
    expect(screen.getByText('Профили не настроены.')).toBeInTheDocument();
  }, 15_000);

  it('requests a week range ending 1ms before the next Monday, not truncated to :59:00', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/rotation-schedule')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [],
              history: [],
              profiles: [],
              warnings: {},
              can_edit: true,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ rows: [] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
    await screen.findByTestId('rotation-calendar-grid');
    const [calendarUrl] = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.includes('/rotation-schedule'));
    const to = new URL(calendarUrl ?? '', 'http://localhost').searchParams.get('to');
    expect(to).toMatch(/T23:59:59\.999Z$/);
  });

  it('fetches the layer catalog once, not again on every week switch', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/rotation-schedule')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [],
              history: [],
              profiles: [],
              warnings: {},
              can_edit: true,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ rows: [{ name: 'Yehorivka RAAS v11' }] }), { status: 200 }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
    await screen.findByTestId('rotation-calendar-grid');
    const layersCallsBefore = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/layers'),
    ).length;
    expect(layersCallsBefore).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Неделя →' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) => String(url).includes('/rotation-schedule')).length,
      ).toBeGreaterThan(1),
    );
    const layersCallsAfter = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/layers'),
    ).length;
    expect(layersCallsAfter).toBe(1);
  });

  it('does not discard an unsaved profile edit when a mutation reloads the calendar', async () => {
    const entryDate = new Date();
    entryDate.setUTCHours(12, 0, 0, 0);
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/rotation-schedule') && init?.method) {
        return Promise.resolve(new Response(JSON.stringify({ warnings: [] }), { status: 200 }));
      }
      if (url.includes('/rotation-schedule')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [
                {
                  id: 'entry-1',
                  scheduled_at: entryDate.toISOString(),
                  layer: 'Yehorivka RAAS v11',
                  mode: 'force_change',
                  enabled: true,
                },
              ],
              history: [],
              profiles: [{ name: 'Weekday', weekday: 1, layers: [] }],
              warnings: {},
              can_edit: true,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ rows: [{ name: 'Yehorivka RAAS v11' }] }), { status: 200 }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
    await screen.findByTestId('rotation-calendar-grid');

    fireEvent.change(screen.getByLabelText('Название профиля'), {
      target: { value: 'Unsaved edit' },
    });
    // Toggling an entry re-runs load(), which used to always overwrite the
    // profiles draft from the server response.
    fireEvent.click(screen.getByRole('button', { name: 'выключить' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true),
    );
    expect(screen.getByLabelText('Название профиля')).toHaveValue('Unsaved edit');
  });

  it('shows calendar and layer-load errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'calendar down' }), {
            status: url.includes('/rotation-schedule') ? 503 : 200,
          }),
        ),
      ),
    );
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
    expect(await screen.findByText('HTTP 503')).toBeInTheDocument();

    cleanup();
    // The layer catalog is fetched independently of the calendar (#638), so a
    // layers failure must surface without a healthy calendar response being
    // mistaken for one.
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/layers')) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'layers down' }), { status: 503 }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [],
              history: [],
              profiles: [],
              warnings: {},
              can_edit: true,
            }),
            { status: 200 },
          ),
        );
      }),
    );
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
    expect(await screen.findByText('HTTP 503')).toBeInTheDocument();
    expect(screen.getByTestId('rotation-calendar-grid')).toBeInTheDocument();
  });

  it('surfaces failures from entry and profile mutations', async () => {
    const entryDate = new Date();
    entryDate.setUTCHours(12, 0, 0, 0);
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method) {
          return Promise.resolve(new Response('down', { status: 503 }));
        }
        if (url.includes('/rotation-schedule')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                entries: [
                  {
                    id: 'entry-1',
                    scheduled_at: entryDate.toISOString(),
                    layer: 'Yehorivka RAAS v11',
                    mode: 'set_next',
                    enabled: true,
                  },
                ],
                history: [],
                profiles: [{ name: 'Weekday', weekday: 1, layers: [] }],
                warnings: {},
                can_edit: true,
              }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/layers')) {
          return Promise.resolve(
            new Response(JSON.stringify({ rows: [{ name: 'Yehorivka RAAS v11' }] }), {
              status: 200,
            }),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      }),
    );
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
    const calendarGrid = screen.getByTestId('rotation-calendar-grid');
    fireEvent.click(within(calendarGrid).getByRole('button', { name: /Yehorivka RAAS v11/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByText('HTTP 503: down')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));

    fireEvent.click(screen.getByRole('button', { name: 'выключить' }));
    expect(await screen.findByText('HTTP 503')).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByTestId('rotation-calendar-grid')).getByRole('button', { name: 'удалить' }),
    );
    expect(await screen.findByText('HTTP 503')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить профили' }));
    expect(await screen.findByText('HTTP 503: down')).toBeInTheDocument();
  });
});

describe('RotationCalendarPage — disabled entries stay visible (#634)', () => {
  it('keeps a disabled entry on the calendar with an «включить» action, instead of making it disappear', async () => {
    const entryDate = new Date();
    entryDate.setUTCHours(12, 0, 0, 0);
    let enabled = true;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/rotation-schedule') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { enabled?: boolean };
        if (typeof body.enabled === 'boolean') enabled = body.enabled;
        return Promise.resolve(new Response(JSON.stringify({ warnings: [] }), { status: 200 }));
      }
      if (url.includes('/rotation-schedule')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entries: [
                {
                  id: 'entry-1',
                  scheduled_at: entryDate.toISOString(),
                  layer: 'Yehorivka RAAS v11',
                  mode: 'force_change',
                  enabled,
                },
              ],
              history: [],
              profiles: [],
              warnings: {},
              can_edit: true,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ rows: [{ name: 'Yehorivka RAAS v11' }] }), { status: 200 }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });

    expect(await screen.findByRole('button', { name: /Yehorivka RAAS v11/ })).toBeInTheDocument();
    expect(screen.getByText('Запланировано')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'выключить' }));
    await waitFor(() => expect(enabled).toBe(false));

    // Disabled — must still be on the grid, labelled and re-enableable, not
    // silently gone (entriesInRange used to drop it here entirely).
    expect(await screen.findByText('Выключено')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Yehorivka RAAS v11/ })).toBeInTheDocument();
    const enableButton = await screen.findByRole('button', { name: 'включить' });

    fireEvent.click(enableButton);
    await waitFor(() => expect(enabled).toBe(true));
    expect(await screen.findByText('Запланировано')).toBeInTheDocument();
  });
});

describe('RotationCalendarPage — ошибки, гонки и повторные нажатия', () => {
  const entryDate = () => {
    const date = new Date();
    date.setUTCHours(12, 0, 0, 0);
    return date;
  };

  const calendarBody = (entries: object[]) =>
    JSON.stringify({ entries, history: [], profiles: [], warnings: {}, can_edit: true });

  async function renderCalendar() {
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RotationCalendarPage params={Promise.resolve({ id: 'server-1' })} />
        </Suspense>,
      );
    });
  }

  it('сбой загрузки календаря — это ошибка, а не пустая неделя и не «Только просмотр»', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url.includes('/rotation-schedule')
            ? new Response('down', { status: 503 })
            : new Response(JSON.stringify({ rows: [] }), { status: 200 }),
        ),
      ),
    );
    await renderCalendar();

    expect(await screen.findByText('HTTP 503')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.queryByTestId('rotation-calendar-grid')).not.toBeInTheDocument();
    expect(screen.queryByText(/Только просмотр/)).not.toBeInTheDocument();
  });

  it('после мутации перезагружается неделя, открытая сейчас, а не та, что была при клике', async () => {
    let releasePatch: (response: Response) => void = () => {};
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/rotation-schedule') && init?.method === 'PATCH') {
        return new Promise<Response>((resolve) => {
          releasePatch = resolve;
        });
      }
      if (url.includes('/rotation-schedule')) {
        return Promise.resolve(
          new Response(
            calendarBody([
              {
                id: 'entry-1',
                scheduled_at: entryDate().toISOString(),
                layer: 'Yehorivka RAAS v11',
                mode: 'set_next',
                enabled: true,
              },
            ]),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ rows: [] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    await renderCalendar();
    await screen.findByTestId('rotation-calendar-grid');

    fireEvent.click(screen.getByRole('button', { name: 'выключить' }));
    fireEvent.click(screen.getByRole('button', { name: 'Неделя →' }));
    const calendarFroms = () =>
      fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.includes('/rotation-schedule?'))
        .map((url) => new URL(url, 'http://localhost').searchParams.get('from'));
    await waitFor(() => expect(calendarFroms()).toHaveLength(2));
    const [thisWeek, nextWeek] = calendarFroms();

    await act(async () => {
      releasePatch(new Response('{}', { status: 200 }));
    });

    await waitFor(() => expect(calendarFroms()).toHaveLength(3));
    expect(calendarFroms().at(-1)).toBe(nextWeek);
    expect(nextWeek).not.toBe(thisWeek);
  });

  it('второй клик по «удалить» не шлёт второй DELETE, пока первый в пути', async () => {
    let releaseDelete: (response: Response) => void = () => {};
    let deletes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url.includes('/rotation-schedule') && init?.method === 'DELETE') {
          deletes += 1;
          return new Promise<Response>((resolve) => {
            releaseDelete = resolve;
          });
        }
        if (url.includes('/rotation-schedule')) {
          return Promise.resolve(
            new Response(
              calendarBody([
                {
                  id: 'entry-1',
                  scheduled_at: entryDate().toISOString(),
                  layer: 'Yehorivka RAAS v11',
                  mode: 'set_next',
                  enabled: true,
                },
              ]),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ rows: [] }), { status: 200 }));
      }),
    );
    await renderCalendar();
    const grid = await screen.findByTestId('rotation-calendar-grid');

    await act(async () => {
      fireEvent.click(within(grid).getByRole('button', { name: 'удалить' }));
    });
    expect(within(grid).getByRole('button', { name: 'удалить' })).toBeDisabled();
    await act(async () => {
      fireEvent.click(within(grid).getByRole('button', { name: 'удалить' }));
    });
    expect(deletes).toBe(1);

    await act(async () => {
      releaseDelete(new Response('{}', { status: 200 }));
    });
  });

  it('время смены в прошлом блокирует создание и объясняет почему', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          new Response(
            url.includes('/rotation-schedule')
              ? calendarBody([])
              : JSON.stringify({ rows: [{ name: 'Yehorivka RAAS v11' }] }),
            { status: 200 },
          ),
        ),
      ),
    );
    await renderCalendar();
    await screen.findByTestId('rotation-calendar-grid');

    fireEvent.click(screen.getAllByRole('button', { name: 'Добавить смену ротации' })[0]!);
    await screen.findByText('Новая смена');
    fireEvent.change(screen.getByLabelText('Время (UTC)'), {
      target: { value: '2020-01-01T10:00' },
    });

    expect(
      screen.getByText('Это время уже прошло: выберите момент в будущем.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Создать' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Время (UTC)'), {
      target: { value: '2099-01-01T10:00' },
    });
    expect(screen.getByRole('button', { name: 'Создать' })).toBeEnabled();
  });
});
