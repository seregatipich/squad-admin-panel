// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useSearchParams } from 'next/navigation';
import { afterEach, describe, expect, it, vi } from 'vitest';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: pushMock, refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers/new'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/components/LogConsole', () => ({ LogConsole: () => null }));

import NewServerPage from './page';

function clickNext() {
  fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
}

function fillName(value: string) {
  fireEvent.change(screen.getByLabelText(/^Название/), { target: { value } });
}

function chooseExternal() {
  fireEvent.click(screen.getByRole('radio', { name: /Подключить существующий/ }));
}

/** Установка: способ → имя → сеть → проверка. Порты остаются значениями по умолчанию. */
function reachInstallReview(name = 'Новый') {
  clickNext();
  fillName(name);
  clickNext();
  clickNext();
}

/** Внешний сервер до кнопки «Подключить». Адрес и пароль задаются на шаге сети. */
function reachExternalReview(name: string, host: string, password: string) {
  chooseExternal();
  clickNext();
  fillName(name);
  clickNext();
  fireEvent.change(screen.getByLabelText(/^Адрес RCON/), { target: { value: host } });
  fireEvent.change(screen.getByLabelText(/^Пароль RCON/), { target: { value: password } });
  clickNext();
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  pushMock.mockClear();
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams() as never);
});

describe('NewServerPage', () => {
  it('is a valid React component', () => {
    expect(NewServerPage).toBeDefined();
    expect(typeof NewServerPage).toBe('function');
  });

  it('ведёт по шагам и подписывает поля по-русски', () => {
    render(<NewServerPage />);

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Как добавить сервер?');
    expect(screen.getByRole('progressbar', { name: 'Прогресс создания сервера' })).toHaveAttribute(
      'aria-valuenow',
      '1',
    );
    expect(screen.queryByLabelText(/^Название/)).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Установить на этом хосте/ })).toBeChecked();

    clickNext();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Как назвать сервер?');
    expect(screen.getByLabelText(/^Название/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Идентификатор/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Slug/)).not.toBeInTheDocument();

    fillName('Новый');
    clickNext();
    expect(screen.getByLabelText('Игровой порт (UDP)')).toBeInTheDocument();
    clickNext();
    expect(screen.getByRole('button', { name: 'Установить' })).toHaveAttribute('type', 'submit');
    expect(screen.getByText('7787')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'К списку серверов' })).toHaveAttribute(
      'href',
      '/servers',
    );
  });

  it('не пускает дальше без названия и возвращает к имени со сводки', () => {
    render(<NewServerPage />);
    clickNext();
    clickNext();

    expect(screen.getByText(/Название обязательно/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Как назвать сервер?');

    fillName('Мой сервер');
    clickNext();
    clickNext();
    fireEvent.click(screen.getByRole('button', { name: 'Изменить имя' }));
    expect(screen.getByLabelText(/^Название/)).toHaveValue('Мой сервер');
  });

  it('идентификатор выводится из названия, пока его не правили руками', () => {
    render(<NewServerPage />);
    clickNext();

    fireEvent.change(screen.getByLabelText(/^Название/), { target: { value: 'My Squad' } });
    const slug = screen.getByLabelText(/^Идентификатор/);
    expect(slug).toHaveValue('my-squad');

    // Правка вручную отвязывает идентификатор от названия.
    fireEvent.change(slug, { target: { value: 'eu-main' } });
    fireEvent.change(screen.getByLabelText(/^Название/), { target: { value: 'Other Name' } });
    expect(screen.getByLabelText(/^Идентификатор/)).toHaveValue('eu-main');
  });

  it('объясняет отказ установки, пока идёт обновление depot', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      Promise.resolve(
        url === '/api/v1/servers'
          ? new Response(JSON.stringify({ id: 'srv-new' }), { status: 201 })
          : new Response(JSON.stringify({ error: 'depot_update_in_progress' }), { status: 409 }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<NewServerPage />);
    reachInstallReview();
    fireEvent.click(screen.getByRole('button', { name: 'Установить' }));

    expect(await screen.findByText(/идёт обновление файлов игры/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/servers/srv-new/install', expect.anything());
  });
});

describe('NewServerPage — сокет прогресса установки (#660)', () => {
  class FakeSocket {
    static instances: FakeSocket[] = [];
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    closed = false;
    constructor(public url: string) {
      FakeSocket.instances.push(this);
    }
    close() {
      this.closed = true;
    }
  }

  async function startInstall() {
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Promise.resolve(
          url === '/api/v1/servers'
            ? new Response(JSON.stringify({ id: 'srv-new' }), { status: 201 })
            : new Response('{}', { status: 202 }),
        ),
      ),
    );
    const view = render(<NewServerPage />);
    reachInstallReview();
    fireEvent.click(screen.getByRole('button', { name: 'Установить' }));
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    return view;
  }

  it('выходит из «Установка…» в ошибку, если сокет закрылся без кадра done', async () => {
    await startInstall();
    act(() => FakeSocket.instances[0]?.onclose?.());
    expect(await screen.findByText(/закрылось раньше отчёта/)).toBeInTheDocument();
  });

  it('закрывает сокет при уходе со страницы', async () => {
    const view = await startInstall();
    view.unmount();
    expect(FakeSocket.instances[0]?.closed).toBe(true);
  });
});

describe('NewServerPage — подключение существующего сервера', () => {
  it('по умолчанию выбран шаг установки, а внешний режим открывает свой шаг сети', () => {
    render(<NewServerPage />);
    expect(screen.getByRole('group', { name: 'Способ добавления сервера' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Адрес RCON/)).not.toBeInTheDocument();

    chooseExternal();
    clickNext();
    fillName('Внешний');
    clickNext();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Как подключиться по RCON?',
    );
    expect(screen.getByLabelText(/^Адрес RCON/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Пароль RCON/)).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText(/^Порт запросов/)).toHaveValue(27165);
    expect(screen.queryByRole('button', { name: 'Подключить' })).not.toBeInTheDocument();
    // Портов маяка у внешнего сервера нет — панель его не запускает.
    expect(screen.queryByLabelText(/^Beacon/)).not.toBeInTheDocument();
  });

  it('отправляет POST /api/v1/servers/external и открывает страницу сервера', async () => {
    const fetchMock = vi.fn(async () =>
      Promise.resolve(
        new Response(JSON.stringify({ id: 'srv-ext', status: 'running', runtime: 'external' }), {
          status: 201,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<NewServerPage />);
    reachExternalReview('RAAS/AAS #1', '203.0.113.10', 's3cret');
    fireEvent.click(screen.getByRole('button', { name: 'Подключить' }));

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/servers/srv-ext'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/servers/external');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      display_name: 'RAAS/AAS #1',
      slug: 'raas-aas-1',
      rcon_host: '203.0.113.10',
      rcon_port: 21114,
      rcon_password: 's3cret',
      query_port: 27165,
      game_port: 7787,
      max_players: 100,
    });
  });

  it('показывает понятную ошибку, когда идентификатор занят', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'slug_in_use', message: 'taken' }), { status: 409 }),
        ),
      ),
    );
    render(<NewServerPage />);
    reachExternalReview('Dup', 'h', 'p');
    fireEvent.click(screen.getByRole('button', { name: 'Подключить' }));

    expect(await screen.findByText(/идентификатор уже занят/)).toBeInTheDocument();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('сетевой сбой при подключении показывает ошибку и снимает состояние загрузки', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    render(<NewServerPage />);
    reachExternalReview('Net', 'h', 'p');
    fireEvent.click(screen.getByRole('button', { name: 'Подключить' }));

    expect(
      await screen.findByText(
        'Не удалось подключить сервер: Не удалось связаться с API. Проверьте соединение.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Подключить' })).toBeEnabled();
  });
});

describe('NewServerPage — сбой сети при установке', () => {
  it('показывает ошибку и не оставляет кнопку в состоянии загрузки', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    render(<NewServerPage />);
    reachInstallReview();
    fireEvent.click(screen.getByRole('button', { name: 'Установить' }));

    expect(
      await screen.findByText(
        'Не удалось создать сервер: Не удалось связаться с API. Проверьте соединение.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Установить' })).toBeEnabled();
  });
});

describe('NewServerPage — проверка полей и сообщения об ошибках', () => {
  it('пустой порт не уходит в API нулём, а называет поле', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<NewServerPage />);
    clickNext();
    fillName('Новый');
    clickNext();
    fireEvent.change(screen.getByLabelText('Игровой порт (UDP)'), { target: { value: '' } });
    clickNext();

    expect(screen.getByText('«Игровой порт (UDP)»: поле не заполнено.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('название с кавычкой отклоняется с точной причиной, а не «Название обязательно»', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<NewServerPage />);
    clickNext();
    fireEvent.change(screen.getByLabelText(/^Название/), { target: { value: 'My "Squad"' } });
    clickNext();

    expect(
      screen.getByText('Название не должно содержать кавычек и переводов строки.'),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('port_conflict и slug_in_use показываются по-русски, а не английским message API', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'port_conflict',
              message: 'One or more ports are already in use by another server.',
            }),
            { status: 409 },
          ),
        ),
      ),
    );
    render(<NewServerPage />);
    reachInstallReview();
    fireEvent.click(screen.getByRole('button', { name: 'Установить' }));

    expect(
      await screen.findByText(
        'Не удалось создать сервер: Один или несколько портов уже заняты другим сервером.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/already in use/)).not.toBeInTheDocument();
  });
});

describe('NewServerPage — повтор установки', () => {
  class FakeSocket {
    static instances: FakeSocket[] = [];
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(public url: string) {
      FakeSocket.instances.push(this);
    }
    close() {}
  }

  function installCalls(fetchMock: { mock: { calls: unknown[][] } }) {
    return fetchMock.mock.calls.filter((call) => call[0] === '/api/v1/servers/srv-failed/install')
      .length;
  }

  it('?retry=<id> повторно запускает установку существующего сервера, не создавая новый', async () => {
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('retry=srv-failed') as never);
    const fetchMock = vi.fn(async (_url: string) =>
      Promise.resolve(new Response('{}', { status: 202 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<NewServerPage />);

    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(FakeSocket.instances[0]?.url).toContain('/api/v1/servers/srv-failed/install/ws');
    expect(installCalls(fetchMock)).toBe(1);
    expect(fetchMock.mock.calls.some((call) => call[0] === '/api/v1/servers')).toBe(false);
    expect(screen.getByText('ID сервера: srv-failed')).toBeInTheDocument();
  });

  it('после сбоя установки показывает ссылку на сервер и кнопку «Повторить установку»', async () => {
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('retry=srv-failed') as never);
    let attempt = 0;
    const fetchMock = vi.fn(async (_url: string) => {
      attempt += 1;
      return Promise.resolve(
        attempt === 1
          ? new Response(JSON.stringify({ error: 'server_not_installable' }), { status: 409 })
          : new Response('{}', { status: 202 }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<NewServerPage />);

    expect(
      await screen.findByText(
        'Не удалось запустить установку: Установка возможна только для нового сервера или после неудачной попытки.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Открыть сервер' })).toHaveAttribute(
      'href',
      '/servers/srv-failed',
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить установку' }));
    });
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(installCalls(fetchMock)).toBe(2);
  });
});
