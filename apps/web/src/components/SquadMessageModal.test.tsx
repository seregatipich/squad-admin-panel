// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SquadMessageModal, type SquadMessageTarget } from './SquadMessageModal';

const TEST_TIMEOUT_MS = 15_000;

const TEMPLATES = [
  {
    id: 't1',
    title: 'Тимчат-варн',
    body: '{player}, соблюдай тимчат!',
    category: 'warn',
    locale: 'ru',
    sort_order: 0,
    is_enabled: true,
    created_by: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

const SERVER_TEMPLATE = {
  id: 't2',
  title: 'Правила сервера',
  body: '{player}, правила сервера {server}: без читов',
  category: 'warn',
  locale: 'ru',
  sort_order: 1,
  is_enabled: true,
  created_by: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const TARGET: SquadMessageTarget = {
  serverId: 'srv-1',
  serverName: 'Server One',
  teamId: 1,
  squadId: 2,
  label: 'Команда 1 · Отряд 2',
  leaderName: 'SquadLeaderNick',
};

function mockFetch(
  overrides: { message?: () => Promise<Response>; templates?: typeof TEMPLATES } = {},
) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/v1/message-templates') && (!init || init.method === undefined)) {
      return Promise.resolve(
        new Response(JSON.stringify(overrides.templates ?? TEMPLATES), { status: 200 }),
      );
    }
    if (url.includes('/squads/2/message')) {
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
    'substitutes {player} with the squad leader nickname when a template is picked',
    async () => {
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      expect(
        screen.getByRole('dialog', { name: 'Сообщение отряду «Команда 1 · Отряд 2»' }),
      ).toBeInTheDocument();
      fireEvent.click(await screen.findByText('Тимчат-варн'));

      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      expect(textarea).toHaveValue('SquadLeaderNick, соблюдай тимчат!');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'substitutes {server} with the server display name and posts the resolved text',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: [SERVER_TEMPLATE] }));
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      fireEvent.click(await screen.findByText('Правила сервера'));

      const resolved = 'SquadLeaderNick, правила сервера Server One: без читов';
      expect(await screen.findByPlaceholderText(/текст сообщения/i)).toHaveValue(resolved);

      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      fireEvent.click(within(confirmDialog()).getByRole('button', { name: 'Отправить сообщение' }));
      await waitFor(() => {
        const post = vi
          .mocked(fetch)
          .mock.calls.find(([url]) => String(url).includes('/squads/2/message'));
        expect(JSON.parse(String(post?.[1]?.body))).toEqual({ message: resolved });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not offer a {player} template when the squad has no known leader',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: [...TEMPLATES, SERVER_TEMPLATE] }));
      render(
        <SquadMessageModal
          target={{ ...TARGET, leaderName: null }}
          onOpenChange={() => undefined}
        />,
      );
      await screen.findByPlaceholderText(/текст сообщения/i);
      expect(screen.queryByText('Тимчат-варн')).not.toBeInTheDocument();
      expect(screen.queryByText('Правила сервера')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not offer a {server} template when the server name is unknown',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: [...TEMPLATES, SERVER_TEMPLATE] }));
      render(
        <SquadMessageModal
          target={{ ...TARGET, serverName: null }}
          onOpenChange={() => undefined}
        />,
      );
      expect(await screen.findByText('Тимчат-варн')).toBeInTheDocument();
      expect(screen.queryByText('Правила сервера')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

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
    'asks for confirmation in a dialog and posts to the squad-message route with team_id',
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
          '/api/v1/servers/srv-1/squads/2/message?team_id=1',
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
        expect.stringContaining('/squads/2/message'),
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
    'flattens a multi-line template into one line',
    async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) =>
          String(input).endsWith('/api/v1/message-templates')
            ? Promise.resolve(
                new Response(
                  JSON.stringify([
                    { ...TEMPLATES[0], title: 'Две строки', body: 'Строка 1\nСтрока 2' },
                  ]),
                ),
              )
            : Promise.reject(new Error('unexpected fetch')),
        ),
      );
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      fireEvent.click(await screen.findByText('Две строки'));

      expect(await screen.findByPlaceholderText(/текст сообщения/i)).toHaveValue(
        'Строка 1 Строка 2',
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports an empty squad instead of claiming the message was sent',
    async () => {
      answerWith({ ok: true, squad_id: 2, team_id: 1, recipients: [] });
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      await sendMessage();

      expect(await screen.findByText('Сообщение никому не доставлено')).toBeInTheDocument();
      expect(screen.queryByText('Сообщение отправлено')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports the delivered count and names the members who did not get the message',
    async () => {
      answerWith({
        ok: true,
        recipients: [
          { target: 'a', name: 'Alpha', ok: true },
          { target: 'b', name: 'Bravo', ok: false, reason: 'rcon_failed' },
          { target: 'c', name: 'Charlie', ok: true },
        ],
      });
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      await sendMessage();

      expect(await screen.findByText('Доставлено 2 из 3')).toBeInTheDocument();
      expect(screen.getByText('Не доставлено: Bravo')).toBeInTheDocument();
      expect(screen.queryByText('Сообщение отправлено')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'says «Сообщение отправлено» when every member received it',
    async () => {
      answerWith({ ok: true, recipients: [{ target: 'a', name: 'Alpha', ok: true }] });
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      await sendMessage();

      expect(await screen.findByText('Сообщение отправлено')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows no doubt text when a member reply is unconfirmed, the UI reports rejections only',
    async () => {
      answerWith({
        ok: true,
        recipients: [{ target: 'a', name: 'Alpha', ok: true, outcome: 'unconfirmed' }],
      });
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      await sendMessage();

      expect(await screen.findByText('Сообщение отправлено')).toBeInTheDocument();
      expect(screen.queryByText(/не подтвердила/i)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows Russian text for the machine error code',
    async () => {
      answerWith({ error: 'squad_message_failed', recipients: [] }, 502);
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      await sendMessage();

      expect(
        await screen.findByText('Сообщение не доставлено ни одному игроку отряда'),
      ).toBeInTheDocument();
      expect(screen.queryByText('squad_message_failed')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'tells the operator to retry when the roster snapshot is stale (409 roster_stale)',
    async () => {
      answerWith({ error: 'roster_stale' }, 409);
      render(<SquadMessageModal target={TARGET} onOpenChange={() => undefined} />);
      await sendMessage();

      expect(
        await screen.findByText('Данные ростера устарели — подождите пару секунд и повторите.'),
      ).toBeInTheDocument();
      expect(screen.queryByText('roster_stale')).toBeNull();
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
