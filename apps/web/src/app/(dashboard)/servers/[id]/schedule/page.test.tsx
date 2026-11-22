// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SchedulePage from './page';

const TASKS = [
  {
    id: 'task-1',
    server_id: 'srv-1',
    name: 'Nightly restart',
    task_type: 'restart',
    params: {},
    scheduled_at: null,
    recurrence: '0 5 * * *',
    enabled: true,
    created_by: null,
    last_executed_at: null,
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: '2026-07-01T00:00:00.000Z',
  },
];

const CAPABILITIES = { restart: true };

const RUNS = [
  {
    id: 'run-1',
    task_id: 'task-1',
    task_name: 'Nightly restart',
    task_type: 'restart',
    executed_at: '2026-07-02T05:00:00.000Z',
    status: 'executed',
    detail: { command: 'restart' },
  },
];

interface CapturedPost {
  url: string;
  // biome-ignore lint/suspicious/noExplicitAny: test captures arbitrary POST bodies
  body: any;
}

function mockCreateFetch(): CapturedPost[] {
  const posts: CapturedPost[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/scheduled-tasks/history')) {
        return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
      }
      if (url.endsWith('/scheduled-tasks')) {
        if (init?.method === 'POST') {
          posts.push({ url, body: JSON.parse(init.body as string) });
          return Promise.resolve(
            new Response(JSON.stringify({ id: 'new-task', server_id: 'srv-1' }), { status: 201 }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ tasks: [], capabilities: CAPABILITIES }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
  return posts;
}

function mockFetch(capabilities = CAPABILITIES, opts: { fail?: 'list' | 'history' } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.includes('/scheduled-tasks/history')) {
        if (opts.fail === 'history') return Promise.resolve(new Response('boom', { status: 500 }));
        return Promise.resolve(new Response(JSON.stringify({ runs: RUNS }), { status: 200 }));
      }
      if (url.endsWith('/scheduled-tasks')) {
        if (opts.fail === 'list') return Promise.resolve(new Response('boom', { status: 500 }));
        return Promise.resolve(
          new Response(JSON.stringify({ tasks: TASKS, capabilities }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
}

beforeEach(() => {
  mockFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <SchedulePage params={Promise.resolve({ id: 'srv-1' })} />
      </Suspense>,
    );
  });
}

/** Создание — в диалоге «Новый рестарт» (§2.B): форма появляется после кнопки в шапке списка. */
function openCreateForm() {
  fireEvent.click(screen.getByRole('button', { name: 'Новая задача' }));
}

/** Дата — русское поле (применяется при уходе из поля), время — «чч:мм». */
function setOneOffMoment(date: string, time: string) {
  const dateInput = screen.getByLabelText('Дата (UTC)');
  fireEvent.change(dateInput, { target: { value: date } });
  fireEvent.blur(dateInput);
  fireEvent.change(screen.getByLabelText('Время (UTC)'), { target: { value: time } });
}

describe('SchedulePage', () => {
  it('is a valid React component', () => {
    expect(SchedulePage).toBeDefined();
    expect(typeof SchedulePage).toBe('function');
  });

  it('renders the task list with the loaded task', async () => {
    await renderPage();
    const list = await screen.findByTestId('scheduled-tasks-list');
    expect(within(list).getByText('Nightly restart')).toBeInTheDocument();
    expect(within(list).getByText('Рестарт')).toBeInTheDocument();
    expect(within(list).getByText(/0 5 \* \* \*/)).toBeInTheDocument();
  });

  it('renders the execution history', async () => {
    await renderPage();
    await screen.findByTestId('scheduled-tasks-history');
    expect(screen.getByText(/Выполнено/)).toBeInTheDocument();
  });

  it('does not label panel-locale history times as UTC; the UTC instant is in the tooltip (B2)', async () => {
    await renderPage();
    const history = await screen.findByTestId('scheduled-tasks-history');
    expect(within(history).getByRole('columnheader', { name: 'Когда' })).toBeInTheDocument();
    expect(within(history).queryByText(/Когда \(UTC\)/)).toBeNull();
    expect(within(history).getByTitle('2026-07-02 05:00:00 UTC')).toBeInTheDocument();
  });

  it('shows an error message when the tasks fetch fails', async () => {
    mockFetch(CAPABILITIES, { fail: 'list' });
    await renderPage();
    await screen.findByText(/HTTP 500/);
  });

  it('shows create/delete controls with the restart capability', async () => {
    await renderPage();
    await screen.findByTestId('scheduled-tasks-list');
    expect(screen.getByRole('button', { name: 'Новая задача' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Удалить задачу/ })).toBeInTheDocument();
  });

  // The panel schedules only restarts: in-game broadcasts are not panel automation (#253), and
  // map rotation is edited only as LayerRotation.cfg (#206).
  it('offers no broadcast or layer task and loads neither templates nor the layer catalog', async () => {
    await renderPage();
    await screen.findByTestId('scheduled-tasks-list');
    expect(screen.queryByLabelText('Тип задачи')).not.toBeInTheDocument();
    expect(screen.queryByText(/Оповещени/)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Текст оповещения')).not.toBeInTheDocument();
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.startsWith('/api/v1/layers'))).toBe(false);
    expect(urls.some((url) => url.startsWith('/api/v1/message-templates'))).toBe(false);
  });

  it('creates a restart task: the POST carries task_type restart and no broadcast fields', async () => {
    const posts = mockCreateFetch();
    await renderPage();
    await screen.findByTestId('scheduled-tasks-list');
    openCreateForm();

    fireEvent.change(screen.getByPlaceholderText('Название задачи'), {
      target: { value: 'Nightly' },
    });
    fireEvent.change(screen.getByLabelText('Тип расписания'), { target: { value: 'cron' } });
    fireEvent.change(screen.getByPlaceholderText('* * * * *'), { target: { value: '0 5 * * *' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать задачу' }));
    });
    await screen.findByText('Задача создана');

    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({
      name: 'Nightly',
      task_type: 'restart',
      recurrence: '0 5 * * *',
    });
  });

  it('hides controls and shows a read-only note without the restart capability', async () => {
    mockFetch({ restart: false });
    await renderPage();
    await screen.findByTestId('scheduled-tasks-list');
    expect(screen.queryByRole('button', { name: 'Новая задача' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Удалить задачу/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Только просмотр/)).toBeInTheDocument();
  });

  it('validates the create form: the submit button enables only once required fields are filled', async () => {
    await renderPage();
    await screen.findByTestId('scheduled-tasks-list');
    openCreateForm();

    const submit = screen.getByRole('button', { name: 'Создать задачу' });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('Название задачи'), {
      target: { value: 'Evening restart' },
    });
    expect(submit).toBeDisabled();

    setOneOffMoment('01.08.2099', '05:00');
    expect(submit).toBeEnabled();
  });

  it('rejects an invalid cron expression in the recurring mode', async () => {
    await renderPage();
    await screen.findByTestId('scheduled-tasks-list');
    openCreateForm();

    fireEvent.change(screen.getByPlaceholderText('Название задачи'), {
      target: { value: 'Cron task' },
    });
    fireEvent.change(screen.getByLabelText('Тип расписания'), {
      target: { value: 'cron' },
    });
    fireEvent.change(screen.getByPlaceholderText('* * * * *'), {
      target: { value: 'not a cron' },
    });
    expect(screen.getByRole('button', { name: 'Создать задачу' })).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('* * * * *'), {
      target: { value: '0 5 * * *' },
    });
    expect(screen.getByRole('button', { name: 'Создать задачу' })).toBeEnabled();
  });

  it('interprets the one-off date as UTC, matching the field label', async () => {
    const posts = mockCreateFetch();
    await renderPage();
    await screen.findByTestId('scheduled-tasks-list');
    openCreateForm();

    fireEvent.change(screen.getByPlaceholderText('Название задачи'), {
      target: { value: 'UTC restart' },
    });
    setOneOffMoment('01.08.2099', '18:00');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Создать задачу' }));
    });
    await screen.findByText('Задача создана');
    expect(posts[0]?.body.scheduled_at).toBe('2099-08-01T18:00:00.000Z');
  });
});

describe('SchedulePage — ошибки, гонки и повторные нажатия', () => {
  const taskFor = (serverId: string, name: string) => ({
    ...TASKS[0],
    id: `task-${serverId}`,
    server_id: serverId,
    name,
  });

  function stubPerServer(handlers: {
    list: (serverId: string) => Promise<Response>;
    onDelete?: (url: string) => Promise<Response>;
  }) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const match = /\/api\/v1\/servers\/([^/]+)\/scheduled-tasks/.exec(url);
        if (url.includes('/scheduled-tasks/history')) {
          return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
        }
        if (match && init?.method === 'DELETE') {
          return handlers.onDelete?.(url) ?? Promise.resolve(new Response('{}', { status: 200 }));
        }
        if (match) return handlers.list(match[1] as string);
        return Promise.resolve(new Response('not found', { status: 404 }));
      }),
    );
  }

  const listResponse = (tasks: object[]) =>
    Promise.resolve(
      new Response(JSON.stringify({ tasks, capabilities: CAPABILITIES }), { status: 200 }),
    );

  it('сбой загрузки показывается ошибкой, а не «Только просмотр» и не «Задач нет»', async () => {
    mockFetch(CAPABILITIES, { fail: 'list' });
    await renderPage();

    expect(await screen.findByText('Не удалось загрузить расписание')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.queryByText(/Только просмотр/)).not.toBeInTheDocument();
    expect(screen.queryByText('Задач нет')).not.toBeInTheDocument();
  });

  it('ответ предыдущего сервера не попадает на страницу текущего', async () => {
    let releaseA: (response: Response) => void = () => {};
    stubPerServer({
      list: (serverId) =>
        serverId === 'srv-a'
          ? new Promise<Response>((resolve) => {
              releaseA = resolve;
            })
          : listResponse([taskFor('srv-b', 'Task of B')]),
    });
    const paramsA = Promise.resolve({ id: 'srv-a' });
    const paramsB = Promise.resolve({ id: 'srv-b' });
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(
        <Suspense fallback={null}>
          <SchedulePage params={paramsA} />
        </Suspense>,
      );
    });
    await act(async () => {
      view?.rerender(
        <Suspense fallback={null}>
          <SchedulePage params={paramsB} />
        </Suspense>,
      );
    });
    expect(await screen.findByText('Task of B')).toBeInTheDocument();

    await act(async () => {
      releaseA(
        new Response(
          JSON.stringify({ tasks: [taskFor('srv-a', 'Task of A')], capabilities: CAPABILITIES }),
          { status: 200 },
        ),
      );
    });

    expect(screen.queryByText('Task of A')).not.toBeInTheDocument();
    expect(screen.getByText('Task of B')).toBeInTheDocument();
  });

  it('кнопка «удалить» блокируется, пока запрос идёт, и второй DELETE не уходит', async () => {
    let releaseDelete: (response: Response) => void = () => {};
    let deletes = 0;
    stubPerServer({
      list: () => listResponse([taskFor('srv-1', 'Nightly restart')]),
      onDelete: () => {
        deletes += 1;
        return new Promise<Response>((resolve) => {
          releaseDelete = resolve;
        });
      },
    });
    await renderPage();
    const button = await screen.findByRole('button', { name: /^Удалить задачу/ });

    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.getByRole('button', { name: /^Удалить задачу/ })).toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Удалить задачу/ }));
    });
    expect(deletes).toBe(1);

    await act(async () => {
      releaseDelete(new Response('{}', { status: 200 }));
    });
  });

  it('время в прошлом блокирует создание разовой задачи и объясняет почему', async () => {
    await renderPage();
    await screen.findByTestId('scheduled-tasks-list');
    openCreateForm();
    fireEvent.change(screen.getByPlaceholderText('Название задачи'), {
      target: { value: 'Late' },
    });
    setOneOffMoment('01.01.2020', '05:00');

    expect(
      screen.getByText('Это время уже прошло: выберите момент в будущем.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Создать задачу' })).toBeDisabled();
  });

  it('невалидная дата в истории не роняет страницу', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/scheduled-tasks/history')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                runs: [{ ...RUNS[0], executed_at: 'не-дата' }],
              }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/scheduled-tasks')) {
          return listResponse([]);
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      }),
    );
    await renderPage();

    expect(await screen.findByText('не-дата')).toBeInTheDocument();
  });
});
