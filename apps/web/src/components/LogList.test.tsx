// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogList } from './LogList';

const SERVERS = [{ id: 'srv-1', display_name: 'Сервер 1' }];

const ENTRIES = [
  {
    id: 'e1',
    ts: Date.parse('2026-07-23T10:00:00.000Z'),
    source: 'bridge',
    level: 'error',
    serverId: 'aaaaaaaa-bbbb-cccc',
    msg: 'соединение с мостом потеряно',
    ctx: { attempt: 3 },
  },
  {
    id: 'e2',
    ts: Date.parse('2026-07-23T10:00:01.000Z'),
    source: 'api',
    level: 'info',
    msg: 'запрос обработан',
  },
];

/**
 * Отвечает записями на первую выдачу и пустотой на дозагрузку (`after=`),
 * иначе секундный опрос дублировал бы строки прямо во время проверки.
 * Запрос с непустым `q` отвечает пустотой — так проверяется выдача под фильтром.
 */
function stubFetch() {
  const fetchMock = vi.fn((url: string) => {
    const empty = url.includes('after=') || /[?&]q=[^&]+/.test(url);
    return Promise.resolve(
      new Response(JSON.stringify({ entries: empty ? [] : ENTRIES }), { status: 200 }),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Источники — выпадающий список (§2.E): чекбоксы появляются после открытия. */
async function openSources() {
  fireEvent.click(screen.getByRole('button', { name: /^Источники/ }));
  await screen.findByRole('checkbox', { name: 'rcon' });
}

describe('LogList', () => {
  it('renders the entries as a table with Russian column headers', async () => {
    stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);

    expect(await screen.findByRole('columnheader', { name: 'Сообщение' })).toBeInTheDocument();
    for (const name of ['Время', 'Уровень', 'Источник', 'Сервер']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    expect(screen.getByText('соединение с мостом потеряно')).toBeInTheDocument();
    expect(screen.getByText('запрос обработан')).toBeInTheDocument();
  });

  it('names the level in text, so the row does not rely on colour alone', async () => {
    stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);

    await screen.findByText('запрос обработан');
    expect(screen.getByText('error')).toBeInTheDocument();
    expect(screen.getByText('info')).toBeInTheDocument();
  });

  it('offers a disclosure only for entries that carry a context', async () => {
    stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);

    const disclosure = await screen.findByRole('button', { name: 'соединение с мостом потеряно' });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'запрос обработан' })).not.toBeInTheDocument();

    fireEvent.click(disclosure);
    await waitFor(() => expect(disclosure).toHaveAttribute('aria-expanded', 'true'));
    expect(document.body.textContent).toContain('"attempt": 3');

    fireEvent.click(disclosure);
    await waitFor(() => expect(disclosure).toHaveAttribute('aria-expanded', 'false'));
  });

  it('separates «nothing found» under a filter from «nothing recorded yet»', async () => {
    stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);
    await screen.findByText('запрос обработан');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск по записям' }), {
      target: { value: 'ничего такого' },
    });

    // Поле поиска отправляет запрос по паузе в наборе.
    const empty = await screen.findByText('Ничего не нашлось');
    expect(empty).toBeInTheDocument();
    expect(screen.queryByText('Записей нет')).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Сбросить фильтры' })[0] as HTMLElement);
    await waitFor(() => expect(screen.getByText('запрос обработан')).toBeInTheDocument());
  });

  it('announces the paused state on the pause button', async () => {
    stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);

    const pause = await screen.findByRole('button', { name: 'Пауза' });
    expect(pause).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(pause);
    expect(await screen.findByRole('button', { name: 'Возобновить' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('keeps the source filter in the request', async () => {
    const fetchMock = stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);
    await screen.findByText('запрос обработан');

    if (!screen.queryByRole('checkbox', { name: 'rcon' })) await openSources();
    fireEvent.click(screen.getByRole('checkbox', { name: 'rcon' }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('src='))).toBe(true),
    );
  });

  it('requests the 1000 entries the subtitle promises (LOGS: subtitle vs. the API default of 500)', async () => {
    const fetchMock = stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);
    await screen.findByText('запрос обработан');

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(new URL(url, 'http://localhost').searchParams.get('limit')).toBe('1000');
  });

  it('keeps polling for the first entry when the initial load returned none', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let call = 0;
    const fetchMock = vi.fn(() => {
      call += 1;
      // Первый запрос (без after=) пуст, второй — с записью: без курсора
      // опрос не должен был бы вовсе повториться.
      const entries = call === 1 ? [] : [ENTRIES[1]];
      return Promise.resolve(new Response(JSON.stringify({ entries }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<LogList servers={SERVERS} canExport={true} />);

    await vi.waitFor(() => expect(screen.getByText('Записей нет')).toBeInTheDocument());

    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(screen.getByText('запрос обработан')).toBeInTheDocument());
  });

  // config-sync is a real source; it must be listed and survive a narrowed filter.
  it('offers config-sync as a source and keeps it in a narrowed filter', async () => {
    const fetchMock = stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);
    await screen.findByText('запрос обработан');

    await openSources();
    expect(screen.getByRole('checkbox', { name: 'config-sync' })).toBeChecked();
    if (!screen.queryByRole('checkbox', { name: 'rcon' })) await openSources();
    fireEvent.click(screen.getByRole('checkbox', { name: 'rcon' }));

    await waitFor(() => {
      const narrowed = fetchMock.mock.calls
        .map(([url]) => new URL(String(url), 'http://x').searchParams.get('src'))
        .find((src) => src !== null);
      expect(narrowed?.split(',')).toContain('C');
      expect(narrowed?.split(',')).not.toContain('R');
    });
  });

  // An empty first page (fresh stream, or a filter matching none of the recent entries) must still leave a cursor so polling starts.
  it('keeps tailing after an empty first response', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.fn((_url: string) =>
      Promise.resolve(new Response(JSON.stringify({ entries: [], newest_scanned_id: '0-0' }))),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<LogList servers={SERVERS} canExport={true} />);
    await vi.waitFor(() => expect(screen.getByText('Записей нет')).toBeInTheDocument());

    await vi.advanceTimersByTimeAsync(1000);

    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('after=0-0'))).toBe(true),
    );
  });

  // The live tail must advance past filtered-out entries, or they are re-read forever and later matches never come.
  it('advances the live-tail cursor to the newest scanned id even when nothing matched', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.fn((url: string) => {
      const body = url.includes('after=')
        ? { entries: [], newest_scanned_id: '200-0' }
        : { entries: [], newest_scanned_id: '100-0' };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<LogList servers={SERVERS} canExport={true} />);
    await vi.waitFor(() => expect(screen.getByText('Записей нет')).toBeInTheDocument());

    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);

    await vi.waitFor(() => {
      const urls = fetchMock.mock.calls.map(([url]) => url);
      expect(urls.some((u) => u.includes('after=100-0'))).toBe(true);
      expect(urls.some((u) => u.includes('after=200-0'))).toBe(true);
    });
  });

  it('hides the export link without the host:metrics permission', async () => {
    stubFetch();
    render(<LogList servers={SERVERS} canExport={false} />);
    await screen.findByText('запрос обработан');

    expect(screen.queryByRole('link', { name: 'Экспорт' })).not.toBeInTheDocument();
  });

  it('shows a retryable error instead of an endless skeleton when the first load fails', async () => {
    let failing = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          failing
            ? new Response('{}', { status: 500 })
            : new Response(JSON.stringify({ entries: ENTRIES }), { status: 200 }),
        ),
      ),
    );
    render(<LogList servers={SERVERS} canExport={true} />);

    expect(await screen.findByText('Не удалось загрузить записи')).toBeInTheDocument();
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    expect(await screen.findByText('запрос обработан')).toBeInTheDocument();
  });

  it('renders the entry time in the local zone, not as UTC ISO text', async () => {
    stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);
    await screen.findByText('запрос обработан');

    const expected = new Date(ENTRIES[0]?.ts as number).toLocaleTimeString('ru-RU', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
    });
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it('exports with the filters that are active in the list', async () => {
    stubFetch();
    render(<LogList servers={SERVERS} canExport={true} />);
    await screen.findByText('запрос обработан');

    fireEvent.change(screen.getByRole('combobox', { name: 'Минимальный уровень' }), {
      target: { value: 'warn' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Сервер' }), {
      target: { value: 'srv-1' },
    });
    if (!screen.queryByRole('checkbox', { name: 'rcon' })) await openSources();
    fireEvent.click(screen.getByRole('checkbox', { name: 'rcon' }));

    await waitFor(() => {
      const href = screen.getByRole('link', { name: 'Экспорт' }).getAttribute('href') ?? '';
      const url = new URL(href, 'http://x');
      expect(url.pathname).toBe('/api/v1/logs/export');
      expect(url.searchParams.get('lvl')).toBe('warn');
      expect(url.searchParams.get('srv')).toBe('srv-1');
      expect(url.searchParams.get('src')).not.toContain('R');
      expect(url.searchParams.has('limit')).toBe(false);
    });
  });

  // Regression: a poll slower than the 1 s tick used to overlap the next one,
  // and both prepended the same rows.
  it('does not start another poll while the previous one is still in flight', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pollUrls: string[] = [];
    const fetchMock = vi.fn((url: string) => {
      if (!url.includes('after=')) {
        return Promise.resolve(
          new Response(JSON.stringify({ entries: ENTRIES, newest_scanned_id: '5-0' })),
        );
      }
      pollUrls.push(url);
      return new Promise<Response>(() => undefined);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<LogList servers={SERVERS} canExport={true} />);
    await vi.waitFor(() => expect(screen.getByText('запрос обработан')).toBeInTheDocument());

    await vi.advanceTimersByTimeAsync(4000);

    expect(pollUrls).toHaveLength(1);
  });

  // Regression: a poll that answered after a filter change prepended the old
  // filter's rows to the new list.
  it('drops a poll response that arrives after the filter changed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const stale = {
      id: 'stale-1',
      ts: Date.parse('2026-07-23T10:00:02.000Z'),
      source: 'api',
      level: 'info',
      msg: 'запись прошлого фильтра',
    };
    const heldPolls: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('after=')) {
        return new Promise<Response>((resolve) => {
          heldPolls.push(resolve);
        });
      }
      const filtered = url.includes('lvl=error');
      return Promise.resolve(
        new Response(
          JSON.stringify({ entries: filtered ? [] : ENTRIES, newest_scanned_id: '5-0' }),
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<LogList servers={SERVERS} canExport={true} />);
    await vi.waitFor(() => expect(screen.getByText('запрос обработан')).toBeInTheDocument());
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('after='))).toBe(true),
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Минимальный уровень' }), {
      target: { value: 'error' },
    });
    await vi.waitFor(() => expect(screen.getByText('Ничего не нашлось')).toBeInTheDocument());
    // The first held poll belongs to the filter that was just replaced.
    heldPolls[0]?.(new Response(JSON.stringify({ entries: [stale], newest_scanned_id: '6-0' })));
    await act(() => vi.advanceTimersByTimeAsync(10));

    expect(screen.queryByText('запись прошлого фильтра')).not.toBeInTheDocument();
  });
});
