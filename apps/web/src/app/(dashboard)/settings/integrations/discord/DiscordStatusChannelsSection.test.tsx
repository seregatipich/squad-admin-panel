// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '@/test-support';
import DiscordStatusChannelsSection, { statusChannelPreview } from './DiscordStatusChannelsSection';

const ITEMS = [
  {
    server_id: 'srv-1',
    display_name: 'Main #1',
    slug: 'main-1',
    channel_id: '600000000000000101',
  },
  { server_id: 'srv-2', display_name: 'Main #2', slug: 'main-2', channel_id: null },
];

interface Routes {
  list?: () => Promise<Response>;
  save?: (body: unknown) => Promise<Response>;
}

function mockFetch(routes: Routes = {}) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.includes('/status-channel') && init?.method === 'PUT') {
      return routes.save
        ? routes.save(body)
        : Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    if (url.endsWith('/api/v1/integrations/discord/status-channels')) {
      return routes.list
        ? routes.list()
        : Promise.resolve(new Response(JSON.stringify({ items: ITEMS }), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url} ${init?.method}`));
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('statusChannelPreview', () => {
  it('shows the template a configured channel will be renamed to', () => {
    expect(statusChannelPreview('600000000000000101')).toBe('● narva_0x0 · админов: 0');
  });

  it('returns null when no channel is configured', () => {
    expect(statusChannelPreview(null)).toBeNull();
  });
});

describe('DiscordStatusChannelsSection', () => {
  it('lists every server with its configured status channel', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<DiscordStatusChannelsSection />);

    expect(await screen.findByText('Main #1')).toBeInTheDocument();
    expect(screen.getByText('Main #2')).toBeInTheDocument();
    expect(screen.getByDisplayValue('600000000000000101')).toBeInTheDocument();
  });

  it('renders nothing when the API answers 403 (self-hide-on-403 gating)', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        list: () =>
          Promise.resolve(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })),
      }),
    );
    const { container } = render(<DiscordStatusChannelsSection />);

    await waitFor(() => expect(container.querySelector('section')).toBeNull());
  });

  it('saves an edited channel id through the PUT route', async () => {
    const save = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
    );
    vi.stubGlobal('fetch', mockFetch({ save }));
    render(<DiscordStatusChannelsSection />);

    const input = await screen.findByLabelText('ID статус-канала для Main #2');
    await userEvent.type(input, '600000000000000202');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #2' }));

    await waitFor(() => expect(save).toHaveBeenCalledWith({ channel_id: '600000000000000202' }));
  });

  it('clears the channel when the field is emptied', async () => {
    const save = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
    );
    vi.stubGlobal('fetch', mockFetch({ save }));
    render(<DiscordStatusChannelsSection />);

    const input = await screen.findByLabelText('ID статус-канала для Main #1');
    await userEvent.clear(input);
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #1' }));

    await waitFor(() => expect(save).toHaveBeenCalledWith({ channel_id: null }));
  });

  it('surfaces a save failure to the operator', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        save: () =>
          Promise.resolve(
            new Response(JSON.stringify({ error: 'server_not_found' }), { status: 404 }),
          ),
      }),
    );
    render(<DiscordStatusChannelsSection />);

    const input = await screen.findByLabelText('ID статус-канала для Main #2');
    await userEvent.type(input, '600000000000000202');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #2' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/не удалось/i);
  });

  it('shows a load error instead of an endless skeleton on a network failure (#707)', async () => {
    vi.stubGlobal('fetch', mockFetch({ list: () => Promise.reject(new TypeError('offline')) }));
    render(<DiscordStatusChannelsSection />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось загрузить статус-каналы.',
    );
  });

  it('does not report a save failure when only the reload after a successful save fails (#707)', async () => {
    let listCalls = 0;
    vi.stubGlobal(
      'fetch',
      mockFetch({
        list: () => {
          listCalls += 1;
          return listCalls === 1
            ? Promise.resolve(new Response(JSON.stringify({ items: ITEMS }), { status: 200 }))
            : Promise.reject(new TypeError('offline'));
        },
      }),
    );
    render(<DiscordStatusChannelsSection />);

    const input = await screen.findByLabelText('ID статус-канала для Main #2');
    await userEvent.type(input, '600000000000000202');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #2' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось загрузить статус-каналы.',
    );
    expect(screen.queryByText(/не удалось сохранить/i)).not.toBeInTheDocument();
  });

  it("keeps another row's unsaved edit when a different row is saved", async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<DiscordStatusChannelsSection />);

    const first = await screen.findByLabelText('ID статус-канала для Main #1');
    await userEvent.type(first, '9');
    const second = screen.getByLabelText('ID статус-канала для Main #2');
    await userEvent.type(second, '600000000000000202');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #2' }));

    await waitFor(() => expect(screen.getByText('Сохранено')).toBeInTheDocument());
    expect(screen.getByLabelText('ID статус-канала для Main #1')).toHaveValue(
      '6000000000000001019',
    );
  });

  it('labels the name preview as an example with conventional values', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<DiscordStatusChannelsSection />);

    expect(await screen.findByText(/пример имени \(значения условные\)/)).toBeInTheDocument();
  });

  it('keeps the rows of the newest reload when the reload of an earlier save answers last', async () => {
    const slowReload = deferred<Response>();
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      mockFetch({
        list: () => {
          reads += 1;
          if (reads === 2) return slowReload.promise;
          const name = reads === 3 ? 'Main #1 (новый)' : 'Main #1';
          return Promise.resolve(
            new Response(
              JSON.stringify({ items: [{ ...ITEMS[0], display_name: name }, ITEMS[1]] }),
              {
                status: 200,
              },
            ),
          );
        },
      }),
    );
    render(<DiscordStatusChannelsSection />);

    await screen.findByLabelText('ID статус-канала для Main #2');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #2' }));
    await waitFor(() => expect(reads).toBe(2));
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #1' }));
    expect(await screen.findByText('Main #1 (новый)')).toBeInTheDocument();
    slowReload.resolve(
      new Response(
        JSON.stringify({ items: [{ ...ITEMS[0], display_name: 'Main #1 (старый)' }, ITEMS[1]] }),
        { status: 200 },
      ),
    );
    await act(async () => {});

    expect(screen.getByText('Main #1 (новый)')).toBeInTheDocument();
    expect(screen.queryByText('Main #1 (старый)')).not.toBeInTheDocument();
  });

  it('does not report the network failure of the reload of an earlier save', async () => {
    const slowReload = deferred<Response>();
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      mockFetch({
        list: () => {
          reads += 1;
          if (reads === 2) return slowReload.promise;
          return Promise.resolve(new Response(JSON.stringify({ items: ITEMS }), { status: 200 }));
        },
      }),
    );
    render(<DiscordStatusChannelsSection />);

    await screen.findByLabelText('ID статус-канала для Main #2');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #2' }));
    await waitFor(() => expect(reads).toBe(2));
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить статус-канал Main #1' }));
    await waitFor(() => expect(reads).toBe(3));
    slowReload.reject(new Error('offline'));
    await act(async () => {});

    expect(screen.queryByText('Не удалось загрузить статус-каналы.')).not.toBeInTheDocument();
  });

  it('reports a list the API refused to serve', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({ list: () => Promise.resolve(new Response(null, { status: 500 })) }),
    );
    render(<DiscordStatusChannelsSection />);

    expect(await screen.findByText('Не удалось загрузить статус-каналы.')).toBeInTheDocument();
  });
});
