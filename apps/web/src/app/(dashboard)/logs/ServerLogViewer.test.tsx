// @vitest-environment happy-dom
import type { ServerListItem } from '@squad/shared-types';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ServerLogViewer } from './ServerLogViewer';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const servers = [
  { id: 's1', display_name: 'Альфа' },
  { id: 's2', display_name: 'Браво' },
] as unknown as ServerListItem[];

function stubTail(text = 'LogSquad: ready\nLogNet: join\n', status = 200) {
  const fetchMock = vi.fn(async () => new Response(text, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function urls(fetchMock: ReturnType<typeof stubTail>): string[] {
  return fetchMock.mock.calls.map((call) => (call as unknown as [string])[0]);
}

describe('ServerLogViewer', () => {
  it('reads the first server tail as text/plain with lines=200', async () => {
    const fetchMock = stubTail();
    await act(async () => {
      render(<ServerLogViewer servers={servers} />);
    });
    expect(await screen.findByText('LogSquad: ready')).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/servers/s1/log?lines=200');
    expect(new Headers(init.headers).get('accept')).toBe('text/plain');
    expect(screen.getByText('Лог: Альфа (последние 200 строк)')).toBeInTheDocument();
  });

  it('re-reads the tail for another server and another line count', async () => {
    const fetchMock = stubTail();
    await act(async () => {
      render(<ServerLogViewer servers={servers} />);
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: 's2' } });
    });
    await waitFor(() => expect(urls(fetchMock)).toContain('/api/v1/servers/s2/log?lines=200'));
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: '2000 строк' }));
    });
    await waitFor(() => expect(urls(fetchMock)).toContain('/api/v1/servers/s2/log?lines=2000'));
    expect(screen.getByRole('link', { name: 'Скачать' })).toHaveAttribute(
      'href',
      '/api/v1/servers/s2/log?lines=2000',
    );
  });

  it('says the log is empty when the server wrote nothing', async () => {
    stubTail('');
    await act(async () => {
      render(<ServerLogViewer servers={servers} />);
    });
    expect(await screen.findByText('Лог пуст: сервер ещё ничего не написал.')).toBeInTheDocument();
  });

  it('shows an error banner when the tail cannot be read', async () => {
    stubTail('{"code":"server_inactive"}', 409);
    await act(async () => {
      render(<ServerLogViewer servers={servers} />);
    });
    expect(await screen.findByRole('button', { name: 'Переподключиться' })).toBeInTheDocument();
  });

  it('asks nothing and explains when there are no servers', async () => {
    const fetchMock = stubTail();
    await act(async () => {
      render(<ServerLogViewer servers={[]} />);
    });
    expect(screen.getByText('Серверов пока нет')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
