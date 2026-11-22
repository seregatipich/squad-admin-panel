// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ push, refresh: vi.fn() })),
}));
let latestForceStopProps: { onConfirm: () => Promise<void> } | undefined;
vi.mock('@/components/ForceStopDialog', () => ({
  ForceStopDialog: (props: { onConfirm: () => Promise<void> }) => {
    latestForceStopProps = props;
    return null;
  },
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));

let latestProgressModalProps:
  | { open: boolean; onDone?: (final: 'done' | 'error', error?: string) => void }
  | undefined;
vi.mock('@/components/UpdateProgressModal', () => ({
  UpdateProgressModal: (props: {
    open: boolean;
    onDone?: (final: 'done' | 'error', error?: string) => void;
  }) => {
    latestProgressModalProps = props;
    return null;
  },
}));

import { ServerControls } from './ServerControls';

const SERVER_ID = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';

function serverBody(status: string, runtime?: string) {
  return { server: { id: SERVER_ID, display_name: 'Test Server', status, runtime } };
}

type Handler = (url: string, init?: RequestInit) => Response | undefined;

function stubFetch(status: string, runtime?: string, extra?: Handler) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = extra?.(url, init);
    if (handled) return handled;
    if (url === `/api/v1/servers/${SERVER_ID}` && !init?.method) {
      return { ok: true, json: async () => serverBody(status, runtime) } as Response;
    }
    throw new Error(`unexpected fetch: ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function callsTo(fetchMock: ReturnType<typeof stubFetch>, method: string, url: string): number {
  return fetchMock.mock.calls.filter((call) => call[0] === url && call[1]?.method === method)
    .length;
}

async function renderControls() {
  await act(async () => {
    render(<ServerControls serverId={SERVER_ID} />);
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  latestProgressModalProps = undefined;
  latestForceStopProps = undefined;
});

/** «Обновить Squad» first warns that the shared host depot changes; confirm it. */
async function confirmUpdate() {
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/общий depot Squad на этом хосте/)).toBeInTheDocument();
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Обновить' }));
  });
}

describe('ServerControls', () => {
  it('enables start only for a stopped server and posts the start action', async () => {
    const fetchMock = stubFetch('stopped', undefined, (url, init) =>
      url === `/api/v1/servers/${SERVER_ID}/start` && init?.method === 'POST'
        ? ({ ok: true, text: async () => '' } as Response)
        : undefined,
    );
    await renderControls();

    const start = await screen.findByRole('button', { name: 'Старт' });
    expect(start).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Стоп' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Рестарт' })).toBeDisabled();

    await act(async () => {
      fireEvent.click(start);
    });
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST', `/api/v1/servers/${SERVER_ID}/start`)).toBe(1),
    );
  });

  it('enables stop and restart for a running server', async () => {
    stubFetch('running');
    await renderControls();

    expect(await screen.findByRole('button', { name: 'Старт' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Стоп' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Рестарт' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Обновить Squad' })).not.toBeInTheDocument();
  });

  it('shows a network failure instead of leaking an unhandled rejection', async () => {
    stubFetch('stopped', undefined, (url, init) => {
      if (url === `/api/v1/servers/${SERVER_ID}/start` && init?.method === 'POST') {
        throw new TypeError('Failed to fetch');
      }
      return undefined;
    });
    await renderControls();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Старт' }));
    });
    expect(
      await screen.findByText(
        'Не удалось выполнить «Старт»: Не удалось связаться с API. Проверьте соединение.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the API error when an action fails', async () => {
    stubFetch('stopped', undefined, (url, init) =>
      url === `/api/v1/servers/${SERVER_ID}/start` && init?.method === 'POST'
        ? ({ ok: false, status: 500, text: async () => 'boom' } as Response)
        : undefined,
    );
    await renderControls();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Старт' }));
    });
    expect(
      await screen.findByText(
        'Не удалось выполнить «Старт»: Ошибка на стороне сервера панели. Подробности — в журнале API.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
  });

  it('shows a rejected action request as an error instead of an unhandled rejection', async () => {
    stubFetch('stopped', undefined, (url, init) => {
      if (url === `/api/v1/servers/${SERVER_ID}/start` && init?.method === 'POST') {
        throw new Error('network down');
      }
      return undefined;
    });
    await renderControls();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Старт' }));
    });
    expect(
      await screen.findByText(
        'Не удалось выполнить «Старт»: Не удалось связаться с API. Проверьте соединение.',
      ),
    ).toBeInTheDocument();
  });

  it('clears a poll error once a later poll succeeds', async () => {
    vi.useFakeTimers();
    let failing = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        failing
          ? ({ ok: false, status: 502 } as Response)
          : ({ ok: true, json: async () => serverBody('running') } as Response),
      ),
    );
    await act(async () => {
      render(<ServerControls serverId={SERVER_ID} />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    failing = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    vi.useRealTimers();
    expect(screen.queryByText('HTTP 502')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Стоп' })).toBeEnabled();
  });

  it('offers the game update for a freshly installed (ready) server and blocks start while installing', async () => {
    stubFetch('ready');
    await renderControls();
    expect(await screen.findByRole('button', { name: 'Обновить Squad' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Старт' })).toBeEnabled();
    cleanup();

    stubFetch('installing');
    await renderControls();
    expect(await screen.findByRole('button', { name: 'Старт' })).toBeDisabled();
  });

  it('starts an update, opens the progress modal, and resets on completion', async () => {
    let updateCalled = false;
    stubFetch('stopped', undefined, (url, init) => {
      if (url === `/api/v1/servers/${SERVER_ID}/update` && init?.method === 'POST') {
        updateCalled = true;
        return { ok: true, json: async () => ({ status: 'started' }) } as Response;
      }
      return undefined;
    });
    await renderControls();

    fireEvent.click(await screen.findByRole('button', { name: 'Обновить Squad' }));
    await confirmUpdate();

    await waitFor(() => expect(updateCalled).toBe(true));
    await waitFor(() => expect(latestProgressModalProps?.open).toBe(true));
    expect(await screen.findByText('Обновление... (открыть лог)')).toBeInTheDocument();

    act(() => latestProgressModalProps?.onDone?.('done'));

    await waitFor(() =>
      expect(screen.queryByText('Обновление... (открыть лог)')).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole('button', { name: 'Обновить Squad' })).toBeInTheDocument();
  });

  // The depot is shared by every server, so the API refuses the update while another is live; the operator must learn why in Russian.
  it('explains a servers_running refusal and keeps the progress modal closed', async () => {
    stubFetch('stopped', undefined, (url, init) =>
      url === `/api/v1/servers/${SERVER_ID}/update` && init?.method === 'POST'
        ? ({
            ok: false,
            status: 409,
            text: async () => JSON.stringify({ error: 'servers_running', server_ids: ['a', 'b'] }),
          } as Response)
        : undefined,
    );
    await renderControls();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Обновить Squad' }));
    });
    await confirmUpdate();

    expect(
      await screen.findByText(
        'Обновление меняет общий depot всех серверов хоста. Сначала остановите запущенные серверы: 2.',
      ),
    ).toBeInTheDocument();
    expect(latestProgressModalProps?.open ?? false).toBe(false);
  });

  it('opens the progress modal on depot_update_in_progress instead of showing an error', async () => {
    stubFetch('stopped', undefined, (url, init) =>
      url === `/api/v1/servers/${SERVER_ID}/update` && init?.method === 'POST'
        ? ({
            ok: false,
            status: 409,
            text: async () => JSON.stringify({ error: 'depot_update_in_progress' }),
          } as Response)
        : undefined,
    );
    await renderControls();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Обновить Squad' }));
    });
    await confirmUpdate();

    await waitFor(() => expect(latestProgressModalProps?.open).toBe(true));
    expect(screen.queryByText('HTTP 409')).not.toBeInTheDocument();
    expect(await screen.findByText('Обновление... (открыть лог)')).toBeInTheDocument();
  });

  it('deletes the server only after its exact name is typed back', async () => {
    const fetchMock = stubFetch('stopped', undefined, (url, init) =>
      url === `/api/v1/servers/${SERVER_ID}` && init?.method === 'DELETE'
        ? ({ ok: true, text: async () => '' } as Response)
        : undefined,
    );
    await renderControls();

    // «Опасная зона» — отдельная карточка (§1.2), удаление — её кнопкой.
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить сервер…' }));

    const confirm = await screen.findByRole('button', { name: 'Удалить сервер' });
    expect(confirm).toBeDisabled();
    expect(callsTo(fetchMock, 'DELETE', `/api/v1/servers/${SERVER_ID}`)).toBe(0);

    fireEvent.change(screen.getByLabelText('Введите имя сервера'), {
      target: { value: 'Test Server' },
    });
    expect(confirm).toBeEnabled();

    await act(async () => {
      fireEvent.click(confirm);
    });
    await waitFor(() =>
      expect(callsTo(fetchMock, 'DELETE', `/api/v1/servers/${SERVER_ID}`)).toBe(1),
    );
    expect(push).toHaveBeenCalledWith(`/servers/archive/${SERVER_ID}`);
  });

  it('hides container lifecycle for an external server but keeps deletion', async () => {
    stubFetch('running', 'external');
    await renderControls();

    expect(await screen.findByText(/Внешний сервер: запуск и остановка/)).toBeInTheDocument();
    for (const name of ['Старт', 'Стоп', 'Рестарт', 'Обновить Squad']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('heading', { name: 'Опасная зона' })).toBeInTheDocument();
  });

  it('renders nothing until the server has loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503 }) as Response),
    );
    await renderControls();

    expect(screen.queryByRole('heading', { name: 'Опасная зона' })).not.toBeInTheDocument();
  });

  // ForceStopDialog shows the rejection message, so it must name the API's reason, in Russian.
  it('rejects the force-stop confirmation with the API reason in Russian', async () => {
    stubFetch('running', undefined, (url, init) =>
      url === `/api/v1/servers/${SERVER_ID}/force-stop` && init?.method === 'POST'
        ? ({
            ok: false,
            status: 409,
            text: async () => JSON.stringify({ error: 'server_not_stoppable', status: 'stopped' }),
          } as Response)
        : undefined,
    );
    await renderControls();
    await screen.findByRole('button', { name: 'Стоп' });

    await expect(latestForceStopProps?.onConfirm()).rejects.toThrow(
      'Сервер сейчас нельзя остановить: он не запущен.',
    );
  });
});

describe('ServerControls — опрос статуса (#641)', () => {
  function getCalls(fetchMock: ReturnType<typeof stubFetch>): number {
    return fetchMock.mock.calls.filter((call) => call[0] === `/api/v1/servers/${SERVER_ID}`).length;
  }

  it('не опрашивает /servers/:id, пока вкладка скрыта, и возобновляет при её появлении', async () => {
    const fetchMock = stubFetch('stopped');
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(<ServerControls serverId={SERVER_ID} />);
      });
      const before = getCalls(fetchMock);

      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(getCalls(fetchMock)).toBe(before);

      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(getCalls(fetchMock)).toBeGreaterThan(before);
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      vi.useRealTimers();
    }
  });
});

describe('ServerControls — подтверждение, права и установка', () => {
  function meResponse(permissions: string[]): Handler {
    return (url) =>
      url === '/api/v1/me'
        ? ({ ok: true, json: async () => ({ permissions }) } as Response)
        : undefined;
  }

  const ALL_LIFECYCLE = ['server:start', 'server:stop', 'server:restart', 'server:update'];

  it('stop asks for confirmation naming the online players and posts only after it', async () => {
    const fetchMock = stubFetch('running', undefined, (url, init) => {
      if (url === `/api/v1/servers/${SERVER_ID}` && !init?.method) {
        return {
          ok: true,
          json: async () => ({
            ...serverBody('running'),
            a2s_status: { players: 42 },
          }),
        } as Response;
      }
      if (url === `/api/v1/servers/${SERVER_ID}/stop` && init?.method === 'POST') {
        return { ok: true, text: async () => '' } as Response;
      }
      return meResponse(ALL_LIFECYCLE)(url);
    });
    await renderControls();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Стоп' }));
    });
    expect(await screen.findByText(/Сейчас на сервере игроков: 42/)).toBeInTheDocument();
    expect(callsTo(fetchMock, 'POST', `/api/v1/servers/${SERVER_ID}/stop`)).toBe(0);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Остановить' }));
    });
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST', `/api/v1/servers/${SERVER_ID}/stop`)).toBe(1),
    );
  });

  it('cancelling the restart confirmation sends nothing', async () => {
    const fetchMock = stubFetch('running', undefined, meResponse(ALL_LIFECYCLE));
    await renderControls();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Рестарт' }));
    });
    await screen.findByText(/будет перезапущен/);
    const dialogButton = screen.getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement;
    await act(async () => {
      fireEvent.click(dialogButton);
    });

    expect(callsTo(fetchMock, 'POST', `/api/v1/servers/${SERVER_ID}/restart`)).toBe(0);
  });

  it('hides the buttons the user has no permission for', async () => {
    stubFetch('stopped', undefined, meResponse(['server:start']));
    await renderControls();

    expect(await screen.findByRole('button', { name: 'Старт' })).toBeInTheDocument();
    for (const name of ['Стоп', 'Рестарт', 'Обновить Squad', 'Принудительная остановка']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('heading', { name: 'Опасная зона' })).not.toBeInTheDocument();
  });

  it('offers a retry link instead of Start for a server whose install failed', async () => {
    stubFetch('failed', undefined, meResponse([...ALL_LIFECYCLE, 'server:install']));
    await renderControls();

    const retry = await screen.findByRole('link', { name: 'Повторить установку' });
    expect(retry).toHaveAttribute('href', `/servers/new?retry=${SERVER_ID}`);
    expect(screen.queryByRole('button', { name: 'Старт' })).not.toBeInTheDocument();
  });
});
