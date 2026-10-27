// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BroadcastComposer } from './BroadcastComposer';

const TEST_TIMEOUT_MS = 15_000;

const TEMPLATES = [
  {
    id: 't1',
    title: 'Разминка',
    body: 'Всем привет, разминка через 5 минут',
    category: 'info',
    locale: 'ru',
    sort_order: 0,
    is_enabled: true,
    created_by: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 't2',
    title: 'Добро пожаловать',
    body: 'Добро пожаловать на {server}',
    category: 'info',
    locale: 'ru',
    sort_order: 1,
    is_enabled: true,
    created_by: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 't3',
    title: 'Личное предупреждение',
    body: '{player}, не мешайте игре',
    category: 'warn',
    locale: 'ru',
    sort_order: 2,
    is_enabled: true,
    created_by: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

const PLAYER_ONLY_TEMPLATES = TEMPLATES.slice(2);

function mockFetch(
  overrides: { broadcast?: () => Promise<Response>; templates?: typeof TEMPLATES } = {},
) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/v1/message-templates') && (!init || init.method === undefined)) {
      return Promise.resolve(
        new Response(JSON.stringify(overrides.templates ?? TEMPLATES), { status: 200 }),
      );
    }
    if (url.includes('/broadcast')) {
      return overrides.broadcast
        ? overrides.broadcast()
        : Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

/** Окно подтверждения — единственный диалог на экране. */
function confirmDialog(): HTMLElement {
  return screen.getByRole('dialog', { name: 'Отправить объявление' });
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BroadcastComposer', () => {
  it('renders nothing without the chat permission', () => {
    const { container } = render(
      <BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={false} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(fetch).not.toHaveBeenCalled();
  });

  it(
    'shows the plain success text when the game reply is unconfirmed, the UI reports rejections only',
    async () => {
      vi.stubGlobal(
        'fetch',
        mockFetch({
          broadcast: () =>
            Promise.resolve(
              new Response(JSON.stringify({ ok: true, outcome: 'unconfirmed' }), { status: 200 }),
            ),
        }),
      );
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      fireEvent.change(await screen.findByPlaceholderText(/текст объявления/i), {
        target: { value: 'Server restarting soon' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      fireEvent.click(
        within(confirmDialog()).getByRole('button', { name: 'Отправить объявление' }),
      );

      expect(await screen.findByText('Объявление отправлено')).toBeInTheDocument();
      expect(screen.queryByText(/не подтвердила/i)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'disables send while the message is shorter than 2 characters',
    async () => {
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      const input = await screen.findByPlaceholderText(/текст объявления/i);
      const send = screen.getByRole('button', { name: 'Отправить' });
      expect(send).toBeDisabled();

      fireEvent.change(input, { target: { value: 'a' } });
      expect(send).toBeDisabled();

      fireEvent.change(input, { target: { value: 'ab' } });
      expect(send).toBeEnabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'asks for confirmation in a dialog and posts the broadcast on confirm',
    async () => {
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      const input = await screen.findByPlaceholderText(/текст объявления/i);
      fireEvent.change(input, { target: { value: 'Server restarting soon' } });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

      const dialog = confirmDialog();
      expect(within(dialog).getByText(/Server restarting soon/)).toBeInTheDocument();
      expect(fetch).not.toHaveBeenCalledWith('/api/v1/servers/srv-1/broadcast', expect.anything());

      fireEvent.click(within(dialog).getByRole('button', { name: 'Отправить объявление' }));

      await waitFor(() => {
        expect(fetch).toHaveBeenCalledWith(
          '/api/v1/servers/srv-1/broadcast',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ message: 'Server restarting soon' }),
          }),
        );
      });
      await screen.findByText(/отправлено/i);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not send when the confirmation is cancelled',
    async () => {
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      const input = await screen.findByPlaceholderText(/текст объявления/i);
      fireEvent.change(input, { target: { value: 'Server restarting soon' } });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

      const dialog = confirmDialog();
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement);

      await waitFor(() => {
        expect(
          screen.queryByRole('dialog', { name: 'Отправить объявление' }),
        ).not.toBeInTheDocument();
      });
      expect(fetch).not.toHaveBeenCalledWith('/api/v1/servers/srv-1/broadcast', expect.anything());
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'lets the operator pick a template to fill the message',
    async () => {
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /шаблоны/i }));
      fireEvent.click(await screen.findByText('Разминка'));

      const input = await screen.findByPlaceholderText(/текст объявления/i);
      expect(input).toHaveValue('Всем привет, разминка через 5 минут');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'fills the server name into a template and hides player-addressed templates',
    async () => {
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /шаблоны/i }));
      await screen.findByText('Добро пожаловать');
      expect(screen.queryByText('Личное предупреждение')).not.toBeInTheDocument();
      fireEvent.click(screen.getByText('Добро пожаловать'));

      expect(await screen.findByPlaceholderText(/текст объявления/i)).toHaveValue(
        'Добро пожаловать на Alpha',
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'explains why no template fits when every template is player-addressed',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: PLAYER_ONLY_TEMPLATES }));
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /шаблоны/i }));

      expect(await screen.findByText(/ни один из шаблонов не подходит/i)).toBeInTheDocument();
      expect(screen.queryByText('Нет доступных шаблонов.')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows no templates button when no template is enabled',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: [] }));
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      await screen.findByPlaceholderText(/текст объявления/i);
      expect(screen.queryByRole('button', { name: /шаблоны/i })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text for the machine error code of a failed broadcast',
    async () => {
      vi.stubGlobal(
        'fetch',
        mockFetch({
          broadcast: () =>
            Promise.resolve(
              new Response(JSON.stringify({ error: 'broadcast_failed' }), { status: 502 }),
            ),
        }),
      );
      render(<BroadcastComposer serverId="srv-1" serverName="Alpha" canChat={true} />);
      fireEvent.change(await screen.findByPlaceholderText(/текст объявления/i), {
        target: { value: 'Server restarting soon' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      fireEvent.click(
        within(confirmDialog()).getByRole('button', { name: 'Отправить объявление' }),
      );

      expect(
        await screen.findByText('Не удалось доставить объявление на сервер'),
      ).toBeInTheDocument();
      expect(screen.queryByText('broadcast_failed')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});
