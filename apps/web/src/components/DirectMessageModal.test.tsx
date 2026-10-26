// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DirectMessageButton,
  DirectMessageModal,
  type DirectMessageTarget,
} from './DirectMessageModal';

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

const PLAYER_ID = '019e2000-0000-7000-8000-0000000000aa';

const TARGET: DirectMessageTarget = {
  serverId: 'srv-1',
  serverName: 'Server One',
  playerId: PLAYER_ID,
  playerName: 'TargetNick',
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
    if (url.endsWith('/api/v1/servers') && (!init || init.method === undefined)) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              { id: 'srv-1', display_name: 'Server One' },
              { id: 'srv-2', display_name: 'Server Two' },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes(`/players/${PLAYER_ID}/message`)) {
      return overrides.message
        ? overrides.message()
        : Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

/** Окно подтверждения отправки — второй, вложенный диалог. */
function confirmDialog(): HTMLElement {
  return screen.getByRole('dialog', { name: 'Отправить сообщение игроку' });
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DirectMessageButton', () => {
  it('renders nothing without the chat permission', () => {
    const { container } = render(
      <DirectMessageButton playerId={PLAYER_ID} name="TargetNick" canChat={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the message button with the chat permission', () => {
    render(<DirectMessageButton playerId={PLAYER_ID} name="TargetNick" canChat={true} />);
    expect(
      screen.getByRole('button', { name: 'Сообщение игроку: TargetNick' }),
    ).toBeInTheDocument();
  });

  it('renders the icon variant with the same accessible name and opens the modal', () => {
    render(
      <DirectMessageButton playerId={PLAYER_ID} name="TargetNick" canChat={true} variant="icon" />,
    );
    const trigger = screen.getByRole('button', { name: 'Сообщение игроку: TargetNick' });
    // Подпись ушла в aria-label/title — видимого текста «Сообщение» нет.
    expect(trigger).not.toHaveTextContent('Сообщение');
    expect(trigger).toHaveAttribute('title', 'Сообщение игроку: TargetNick');
    fireEvent.click(trigger);
    expect(
      screen.getByRole('dialog', { name: 'Сообщение игроку «TargetNick»' }),
    ).toBeInTheDocument();
  });

  it('opens the modal from the trigger, whoever styles the trigger', () => {
    render(
      <DirectMessageButton
        playerId={PLAYER_ID}
        name="TargetNick"
        canChat={true}
        className="h-6 px-1.5"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Сообщение игроку: TargetNick' }));
    expect(
      screen.getByRole('dialog', { name: 'Сообщение игроку «TargetNick»' }),
    ).toBeInTheDocument();
  });

  it(
    'keeps the typed message when the parent re-renders with the same player',
    async () => {
      // Живой состав перерисовывает строку с кнопкой каждую секунду (тикер `now`).
      const fetchMock = mockFetch();
      vi.stubGlobal('fetch', fetchMock);
      const button = (
        <DirectMessageButton
          serverId="srv-1"
          playerId={PLAYER_ID}
          name="TargetNick"
          canChat={true}
          variant="icon"
        />
      );
      const { rerender } = render(button);
      fireEvent.click(screen.getByRole('button', { name: 'Сообщение игроку: TargetNick' }));
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      fireEvent.change(textarea, { target: { value: 'не уходи с точки' } });

      rerender(
        <DirectMessageButton
          serverId="srv-1"
          playerId={PLAYER_ID}
          name="TargetNick"
          canChat={true}
          variant="icon"
        />,
      );

      await waitFor(() =>
        expect(screen.getByPlaceholderText(/текст сообщения/i)).toHaveValue('не уходи с точки'),
      );
      const templateCalls = fetchMock.mock.calls.filter(([input]) =>
        String(input).endsWith('/api/v1/message-templates'),
      );
      expect(templateCalls).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it('renders nothing when there is no target', () => {
    const { container } = render(
      <DirectMessageButton playerId={null} name="TargetNick" canChat={true} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('DirectMessageModal — шаблоны', () => {
  it('подставляет текст заготовки в поле сообщения и переводит туда фокус', async () => {
    render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
    const textarea = (await screen.findByPlaceholderText(
      /текст сообщения/i,
    )) as HTMLTextAreaElement;
    const template = screen.getAllByRole('button', { name: /предупреждение|информация/i })[0];
    if (!template) throw new Error('в фикстуре нет ни одной заготовки');

    fireEvent.click(template);

    expect(textarea.value.length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(textarea);
  });

  it('держит список заготовок в собственной прокрутке, чтобы поле ввода оставалось видимым', async () => {
    render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
    const list = await screen.findByRole('list', { name: 'Шаблоны сообщений' });
    expect(list.className).toContain('overflow-y-auto');
    expect(list.className).toContain('max-h-96');
  });
});

/** The `{server}` token must be resolved from the server the message is sent to (#180). */
describe('DirectMessageModal — {server}', () => {
  const RESOLVED_ONE = 'TargetNick, правила сервера Server One: без читов';

  function postedMessage(): string {
    const post = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/message'));
    return JSON.parse(String(post?.[1]?.body)).message;
  }

  it(
    'resolves {server} from the roster server and posts the resolved text',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: [SERVER_TEMPLATE] }));
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
      fireEvent.click(await screen.findByText('Правила сервера'));
      expect(await screen.findByPlaceholderText(/текст сообщения/i)).toHaveValue(RESOLVED_ONE);

      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      fireEvent.click(within(confirmDialog()).getByRole('button', { name: 'Отправить сообщение' }));
      await waitFor(() => expect(postedMessage()).toBe(RESOLVED_ONE));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'resolves {server} from the picked server on the player card, and not before one is picked',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: [SERVER_TEMPLATE] }));
      render(
        <DirectMessageModal
          target={{ playerId: PLAYER_ID, playerName: 'TargetNick', serverId: null }}
          onOpenChange={() => undefined}
        />,
      );
      const select = await screen.findByLabelText('Сервер');
      await screen.findByRole('option', { name: 'Server One' });
      expect(screen.queryByText('Правила сервера')).not.toBeInTheDocument();

      fireEvent.change(select, { target: { value: 'srv-1' } });
      fireEvent.click(await screen.findByText('Правила сервера'));
      expect(await screen.findByPlaceholderText(/текст сообщения/i)).toHaveValue(RESOLVED_ONE);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'drops a template text resolved for another server when the server select changes',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: [SERVER_TEMPLATE] }));
      render(
        <DirectMessageModal
          target={{ playerId: PLAYER_ID, playerName: 'TargetNick', serverId: null }}
          onOpenChange={() => undefined}
        />,
      );
      const select = await screen.findByLabelText('Сервер');
      await screen.findByRole('option', { name: 'Server One' });
      fireEvent.change(select, { target: { value: 'srv-1' } });
      fireEvent.click(await screen.findByText('Правила сервера'));
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      expect(textarea).toHaveValue(RESOLVED_ONE);

      fireEvent.change(select, { target: { value: 'srv-2' } });
      expect(textarea).toHaveValue('');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps text the operator edited when the server select changes',
    async () => {
      vi.stubGlobal('fetch', mockFetch({ templates: [SERVER_TEMPLATE] }));
      render(
        <DirectMessageModal
          target={{ playerId: PLAYER_ID, playerName: 'TargetNick', serverId: null }}
          onOpenChange={() => undefined}
        />,
      );
      const select = await screen.findByLabelText('Сервер');
      await screen.findByRole('option', { name: 'Server One' });
      fireEvent.change(select, { target: { value: 'srv-1' } });
      fireEvent.click(await screen.findByText('Правила сервера'));
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      fireEvent.change(textarea, { target: { value: 'my own words' } });

      fireEvent.change(select, { target: { value: 'srv-2' } });
      expect(textarea).toHaveValue('my own words');
    },
    TEST_TIMEOUT_MS,
  );
});

describe('DirectMessageModal', () => {
  it(
    'clears the draft when the modal is reopened or retargeted',
    async () => {
      const { rerender } = render(
        <DirectMessageModal target={TARGET} onOpenChange={() => undefined} />,
      );
      fireEvent.change(await screen.findByPlaceholderText(/текст сообщения/i), {
        target: { value: 'черновик' },
      });

      rerender(<DirectMessageModal target={null} onOpenChange={() => undefined} />);
      rerender(<DirectMessageModal target={{ ...TARGET }} onOpenChange={() => undefined} />);
      expect(await screen.findByPlaceholderText(/текст сообщения/i)).toHaveValue('');

      fireEvent.change(screen.getByPlaceholderText(/текст сообщения/i), {
        target: { value: 'черновик' },
      });
      rerender(
        <DirectMessageModal
          target={{ ...TARGET, playerId: '019e2000-0000-7000-8000-0000000000bb' }}
          onOpenChange={() => undefined}
        />,
      );
      await waitFor(() => expect(screen.getByPlaceholderText(/текст сообщения/i)).toHaveValue(''));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the plain success text when the game reply is unconfirmed, the UI reports rejections only',
    async () => {
      vi.stubGlobal(
        'fetch',
        mockFetch({
          message: () =>
            Promise.resolve(
              new Response(JSON.stringify({ ok: true, outcome: 'unconfirmed' }), { status: 200 }),
            ),
        }),
      );
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
      fireEvent.change(await screen.findByPlaceholderText(/текст сообщения/i), {
        target: { value: 'привет' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      fireEvent.click(within(confirmDialog()).getByRole('button', { name: 'Отправить сообщение' }));

      expect(await screen.findByText('Сообщение отправлено')).toBeInTheDocument();
      expect(screen.queryByText(/не подтвердила/i)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'disables send while the message is shorter than 2 characters',
    async () => {
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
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
    'caps the textarea at 300 characters and shows the counter',
    async () => {
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      expect(textarea).toHaveAttribute('maxLength', '300');
      expect(screen.getByText('0/300')).toBeInTheDocument();

      fireEvent.change(textarea, { target: { value: 'hello' } });
      expect(screen.getByText('5/300')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'substitutes {player} with the target nickname when a template is picked',
    async () => {
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
      expect(
        screen.getByRole('dialog', { name: 'Сообщение игроку «TargetNick»' }),
      ).toBeInTheDocument();
      fireEvent.click(await screen.findByText('Тимчат-варн'));

      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      expect(textarea).toHaveValue('TargetNick, соблюдай тимчат!');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'confirms in a dialog, then posts message and log_to_card to the direct-message route',
    async () => {
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      fireEvent.change(textarea, { target: { value: 'Stop teamkilling' } });
      fireEvent.click(screen.getByLabelText(/записать в карточку/i));
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

      const dialog = confirmDialog();
      expect(within(dialog).getByText(/Stop teamkilling/)).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отправить сообщение' }));

      await waitFor(() => {
        expect(fetch).toHaveBeenCalledWith(
          `/api/v1/servers/srv-1/players/${PLAYER_ID}/message`,
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ message: 'Stop teamkilling', log_to_card: true }),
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
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      fireEvent.change(textarea, { target: { value: 'Stop teamkilling' } });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

      const dialog = confirmDialog();
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement);

      await waitFor(() => {
        expect(
          screen.queryByRole('dialog', { name: 'Отправить сообщение игроку' }),
        ).not.toBeInTheDocument();
      });
      expect(fetch).not.toHaveBeenCalledWith(
        expect.stringContaining('/message'),
        expect.objectContaining({ method: 'POST' }),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows a Russian explanation instead of the raw API error code',
    async () => {
      vi.stubGlobal(
        'fetch',
        mockFetch({
          message: () =>
            Promise.resolve(
              new Response(JSON.stringify({ error: 'player_not_addressable' }), { status: 409 }),
            ),
        }),
      );
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
      fireEvent.change(await screen.findByPlaceholderText(/текст сообщения/i), {
        target: { value: 'Stop teamkilling' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      fireEvent.click(within(confirmDialog()).getByRole('button', { name: 'Отправить сообщение' }));

      expect(await screen.findByText(/Игрока нельзя адресовать/)).toBeInTheDocument();
      expect(screen.queryByText('player_not_addressable')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows a server select and blocks send until a server is chosen when serverId is null',
    async () => {
      render(
        <DirectMessageModal
          target={{ ...TARGET, serverId: null }}
          onOpenChange={() => undefined}
        />,
      );
      const select = await screen.findByLabelText('Сервер');
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);
      fireEvent.change(textarea, { target: { value: 'Stop teamkilling' } });

      const send = screen.getByRole('button', { name: 'Отправить' });
      expect(send).toBeDisabled();

      await screen.findByRole('option', { name: 'Server One' });
      fireEvent.change(select, { target: { value: 'srv-1' } });
      expect(send).toBeEnabled();

      fireEvent.click(send);
      fireEvent.click(within(confirmDialog()).getByRole('button', { name: 'Отправить сообщение' }));
      await waitFor(() => {
        expect(fetch).toHaveBeenCalledWith(
          `/api/v1/servers/srv-1/players/${PLAYER_ID}/message`,
          expect.objectContaining({ method: 'POST' }),
        );
      });
    },
    TEST_TIMEOUT_MS,
  );

  // Клик мимо панели и Escape над набранным текстом стирали бы работу оператора.
  it(
    'refuses to dismiss itself on Escape once something is typed',
    async () => {
      const onOpenChange = vi.fn();
      render(<DirectMessageModal target={TARGET} onOpenChange={onOpenChange} />);
      const dialog = screen.getByRole('dialog', { name: 'Сообщение игроку «TargetNick»' });
      const textarea = await screen.findByPlaceholderText(/текст сообщения/i);

      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onOpenChange).toHaveBeenCalledWith(false);

      onOpenChange.mockClear();
      fireEvent.change(textarea, { target: { value: 'Stop teamkilling' } });
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onOpenChange).not.toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'uses a single-line field, so a newline can never reach the RCON worker',
    async () => {
      render(<DirectMessageModal target={TARGET} onOpenChange={() => undefined} />);
      const input = await screen.findByPlaceholderText(/текст сообщения/i);
      expect(input.tagName).toBe('INPUT');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'ignores the close button while the request is in flight',
    async () => {
      const onOpenChange = vi.fn();
      vi.stubGlobal('fetch', mockFetch({ message: () => new Promise<Response>(() => undefined) }));
      render(<DirectMessageModal target={TARGET} onOpenChange={onOpenChange} />);
      fireEvent.change(await screen.findByPlaceholderText(/текст сообщения/i), {
        target: { value: 'Push the flag' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      fireEvent.click(within(confirmDialog()).getByRole('button', { name: 'Отправить сообщение' }));
      const modal = screen.getByRole('dialog', { name: /Сообщение игроку/ });
      await waitFor(() =>
        expect(within(modal).getByRole('button', { name: 'Отмена' })).toBeDisabled(),
      );

      fireEvent.click(within(modal).getByRole('button', { name: 'Закрыть' }));

      expect(onOpenChange).not.toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS,
  );
});
