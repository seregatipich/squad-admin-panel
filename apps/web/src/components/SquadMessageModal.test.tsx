// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SquadMessageModal, type SquadMessageTarget } from './SquadMessageModal';

const TEST_TIMEOUT_MS = 15_000;

const TARGET: SquadMessageTarget = {
  serverId: 'srv-1',
  serverName: 'Server One',
  teamId: 1,
  squadId: 2,
  label: 'Команда 1 · Отряд 2',
  leaderName: 'SquadLeaderNick',
};

function mockFetch(overrides: { message?: () => Promise<Response> } = {}) {
  return vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/message')) {
      return overrides.message
        ? overrides.message()
        : Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

/** Окно подтверждения отправки — второй, вложенный диалог. */
function confirmDialog(): HTMLElement {
  return screen.getByRole('dialog', { name: 'Отправить сообщение отряду' });
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SquadMessageModal', () => {
  it('renders nothing when there is no target', () => {
    const { container } = render(
      <SquadMessageModal target={null} onOpenChange={() => undefined} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it(
    'disables send while the message is shorter than 2 characters',
    async () => {
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      const send = screen.getByRole('button', { name: 'Отправить' });
      expect(send).toBeDisabled();

      fireEvent.change(textarea, { target: { value: 'a' } });
      expect(send).toBeDisabled();

      fireEvent.change(textarea, { target: { value: 'go go go' } });
      expect(send).toBeEnabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'asks for confirmation in a dialog and posts to the squad-message route of team and squad',
    async () => {
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      fireEvent.change(textarea, { target: { value: 'Push the flag' } });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

      const dialog = confirmDialog();
      expect(within(dialog).getByText(/Push the flag/)).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отправить сообщение' }));

      await waitFor(() => {
        expect(fetch).toHaveBeenCalledWith(
          '/api/v1/servers/srv-1/squads/1/2/message',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ message: 'Push the flag' }),
          }),
        );
      });
      await screen.findByText(/сообщение отправлено/i);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not send when the confirmation is cancelled',
    async () => {
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      fireEvent.change(textarea, { target: { value: 'Push the flag' } });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

      const dialog = confirmDialog();
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement);

      await waitFor(() => {
        expect(
          screen.queryByRole('dialog', { name: 'Отправить сообщение отряду' }),
        ).not.toBeInTheDocument();
      });
      expect(fetch).not.toHaveBeenCalledWith(
        expect.stringContaining('/squads/1/2/message'),
        expect.anything(),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'closes when Cancel is clicked',
    async () => {
      const onOpenChange = vi.fn();
      render(<SquadMessageModal target={TARGET} onOpenChange={onOpenChange} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Отмена' }));
      expect(onOpenChange).toHaveBeenCalledWith(false);
    },
    TEST_TIMEOUT_MS,
  );

  // Escape над окном с набранным текстом стирал бы работу оператора без вопроса.
  it(
    'refuses to dismiss itself on Escape once something is typed',
    async () => {
      const onOpenChange = vi.fn();
      render(<SquadMessageModal target={TARGET} onOpenChange={onOpenChange} />);
      const dialog = screen.getByRole('dialog', { name: /Сообщение отряду/ });
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);

      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onOpenChange).toHaveBeenCalledWith(false);

      onOpenChange.mockClear();
      fireEvent.change(textarea, { target: { value: 'Push the flag' } });
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onOpenChange).not.toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS,
  );

  async function sendMessage(text = 'Push the flag') {
    const input = await screen.findByPlaceholderText(/текст сообщения/i);
    fireEvent.change(input, { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: 'Отправить сообщение' }));
  }

  function answerWith(body: unknown, status = 200) {
    vi.stubGlobal(
      'fetch',
      mockFetch({ message: () => Promise.resolve(new Response(JSON.stringify(body), { status })) }),
    );
  }

  it(
    'uses a single-line field, so a newline can never reach the RCON worker',
    async () => {
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      const input = await screen.findByPlaceholderText(/текст сообщения/i);
      expect(input.tagName).toBe('INPUT');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text for the machine error code',
    async () => {
      answerWith(
        { code: 'command_failed', message: 'rejected', details: null, request_id: 'req-1' },
        502,
      );
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      await sendMessage();

      expect(await screen.findByText('Игра не приняла сообщение')).toBeInTheDocument();
      expect(screen.queryByText('command_failed')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'ignores the close button while the request is in flight',
    async () => {
      const onOpenChange = vi.fn();
      vi.stubGlobal('fetch', mockFetch({ message: () => new Promise<Response>(() => undefined) }));
      render(<SquadMessageModal target={TARGET} onOpenChange={onOpenChange} />);
      await sendMessage();
      const modal = screen.getByRole('dialog', { name: /Сообщение отряду/ });
      await waitFor(() =>
        expect(within(modal).getByRole('button', { name: 'Отмена' })).toBeDisabled(),
      );

      fireEvent.click(within(modal).getByRole('button', { name: 'Закрыть' }));

      expect(onOpenChange).not.toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS,
  );
});
