// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatComposer } from './ChatComposer';

const TEST_TIMEOUT_MS = 15_000;

function mockFetch(overrides: { broadcast?: () => Promise<Response> } = {}) {
  return vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/broadcast')) {
      return overrides.broadcast
        ? overrides.broadcast()
        : Promise.resolve(
            new Response(JSON.stringify({ ok: true, request_id: 'req-1' }), { status: 200 }),
          );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

function confirmDialog(): HTMLElement {
  return screen.getByRole('dialog', { name: 'Отправить объявление' });
}

function sendButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Отправить объявление' });
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ChatComposer', () => {
  it('renders nothing without the chat permission', () => {
    const { container } = render(
      <ChatComposer serverId="srv-1" canChat={false} onSent={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(fetch).not.toHaveBeenCalled();
  });

  it(
    'disables send while the message is shorter than 2 characters',
    async () => {
      render(<ChatComposer serverId="srv-1" canChat onSent={vi.fn()} />);
      const input = await screen.findByPlaceholderText(/текст объявления/i);
      expect(sendButton()).toBeDisabled();
      fireEvent.change(input, { target: { value: 'a' } });
      expect(sendButton()).toBeDisabled();
      fireEvent.change(input, { target: { value: 'ab' } });
      expect(sendButton()).toBeEnabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'caps the field at 300 characters',
    async () => {
      render(<ChatComposer serverId="srv-1" canChat onSent={vi.fn()} />);
      const input = await screen.findByPlaceholderText(/текст объявления/i);
      fireEvent.change(input, { target: { value: 'я'.repeat(301) } });
      expect(input).toHaveValue('я'.repeat(300));
      expect(screen.getByText('300/300')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'Enter asks for confirmation, posts the broadcast and reports the sent line',
    async () => {
      const onSent = vi.fn();
      render(<ChatComposer serverId="srv-1" canChat onSent={onSent} />);
      const input = await screen.findByPlaceholderText(/текст объявления/i);
      fireEvent.change(input, { target: { value: 'Server restarting soon' } });
      fireEvent.keyDown(input, { key: 'Enter' });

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
      expect(await screen.findByText('Объявление отправлено')).toBeInTheDocument();
      expect(onSent).toHaveBeenCalledWith('Server restarting soon', 'req-1');
      expect(input).toHaveValue('');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not send when the confirmation is cancelled',
    async () => {
      render(<ChatComposer serverId="srv-1" canChat onSent={vi.fn()} />);
      const input = await screen.findByPlaceholderText(/текст объявления/i);
      fireEvent.change(input, { target: { value: 'Server restarting soon' } });
      fireEvent.click(sendButton());
      fireEvent.click(
        within(confirmDialog()).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement,
      );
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
      render(<ChatComposer serverId="srv-1" canChat onSent={vi.fn()} />);
      fireEvent.change(await screen.findByPlaceholderText(/текст объявления/i), {
        target: { value: 'Server restarting soon' },
      });
      fireEvent.click(sendButton());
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
