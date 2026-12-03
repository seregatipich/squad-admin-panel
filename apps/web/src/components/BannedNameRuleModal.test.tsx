// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BanNickButton, BannedNameRuleModal } from './BannedNameRuleModal';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mockFetchOk(rule: Record<string, unknown> = { id: 1, pattern: 'x' }) {
  return vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(new Response(JSON.stringify(rule), { status: 201 })),
  );
}

describe('BannedNameRuleModal', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <BannedNameRuleModal open={false} onClose={() => {}} onSaved={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('prefills the pattern and match type from `initial` (2-click quick-add)', () => {
    render(
      <BannedNameRuleModal
        open
        initial={{ pattern: 'BadNick', match_type: 'exact' }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    const patternInput = screen.getByLabelText(/паттерн/i) as HTMLInputElement;
    expect(patternInput.value).toBe('BadNick');
    const matchTypeSelect = screen.getByLabelText(/тип матчинга/i) as HTMLSelectElement;
    expect(matchTypeSelect.value).toBe('exact');
  });

  it('the prefilled pattern stays editable', () => {
    render(
      <BannedNameRuleModal
        open
        initial={{ pattern: 'BadNick', match_type: 'exact' }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    const patternInput = screen.getByLabelText(/паттерн/i) as HTMLInputElement;
    fireEvent.change(patternInput, { target: { value: 'EvenWorseNick' } });
    expect(patternInput.value).toBe('EvenWorseNick');
  });

  it('submits a POST with the expected body and calls onSaved', async () => {
    const fetchMock = mockFetchOk({ id: 2, pattern: 'BadNick' });
    vi.stubGlobal('fetch', fetchMock);
    const onSaved = vi.fn();
    render(
      <BannedNameRuleModal
        open
        initial={{ pattern: 'BadNick', match_type: 'exact' }}
        onClose={() => {}}
        onSaved={onSaved}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /добавить/i }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: 2, pattern: 'BadNick' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/banned-names',
      expect.objectContaining({ method: 'POST' }),
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      mode: 'exact',
      pattern: 'BadNick',
      action: 'kick',
      kick_message: null,
      enabled: true,
    });
    expect(body).not.toHaveProperty('match_type');
    expect(body).not.toHaveProperty('is_active');
    expect(body).not.toHaveProperty('reason');
  });

  it('submits a PATCH when editingId is set', async () => {
    const fetchMock = mockFetchOk({ id: 1, pattern: 'Edited' });
    vi.stubGlobal('fetch', fetchMock);
    render(
      <BannedNameRuleModal
        open
        editingId={1}
        initial={{ pattern: 'Edited', match_type: 'exact' }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /сохранить/i }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/banned-names/1',
        expect.objectContaining({ method: 'PATCH' }),
      ),
    );
  });

  it('disables submit and shows an error for an invalid regex pattern', () => {
    render(
      <BannedNameRuleModal
        open
        initial={{ pattern: '(unterminated', match_type: 'regex' }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: /добавить/i })).toBeDisabled();
  });

  it('refuses a catastrophically backtracking regex with a Russian explanation', () => {
    render(
      <BannedNameRuleModal
        open
        initial={{ pattern: '(a+)+$', match_type: 'regex' }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: /добавить/i })).toBeDisabled();
    expect(screen.getByText(/может зависнуть/i)).toBeTruthy();
  });

  it('closes on Escape — the window is a native <dialog>, not a hand-rolled overlay', () => {
    const onClose = vi.fn();
    const { container } = render(
      <BannedNameRuleModal
        open
        initial={{ pattern: 'BadNick' }}
        onClose={onClose}
        onSaved={() => {}}
      />,
    );
    const dialog = container.querySelector('dialog');
    if (!dialog) throw new Error('Окно не отрисовало <dialog>');

    fireEvent.keyDown(dialog, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cannot be closed by any exit while the save request is running', async () => {
    let finish: (response: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const onClose = vi.fn();
    const onSaved = vi.fn();
    const { container } = render(
      <BannedNameRuleModal
        open
        initial={{ pattern: 'BadNick' }}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /добавить/i }));
    await waitFor(() => expect(finish).not.toBeUndefined());

    const dialog = container.querySelector('dialog');
    if (!dialog) throw new Error('Окно не отрисовало <dialog>');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть окно' }));

    expect(onClose).not.toHaveBeenCalled();
    finish(new Response(JSON.stringify({ id: 3, pattern: 'BadNick' }), { status: 201 }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('closes through the dialog close control', () => {
    const onClose = vi.fn();
    render(
      <BannedNameRuleModal
        open
        initial={{ pattern: 'BadNick' }}
        onClose={onClose}
        onSaved={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть окно' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the Russian text of the backend code on a 409 response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              code: 'rule_exists',
              message: 'rule already exists',
              details: null,
              request_id: null,
            }),
            { status: 409 },
          ),
        ),
      ),
    );
    render(
      <BannedNameRuleModal
        open
        initial={{ pattern: 'Dupe', match_type: 'exact' }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /добавить/i }));
    expect(
      await screen.findByText('Для этого типа и сервера правило уже есть.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/already exists/i)).toBeNull();
  });
});

describe('BanNickButton', () => {
  it('renders nothing without the ban permission', () => {
    const { container } = render(<BanNickButton nick="Someone" canBan={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('opens the prefilled modal on click and closes it on save', async () => {
    vi.stubGlobal('fetch', mockFetchOk({ id: 4, pattern: 'Someone' }));
    render(<BanNickButton nick="Someone" canBan />);
    fireEvent.click(screen.getByRole('button', { name: /забанить ник/i }));
    const patternInput = (await screen.findByLabelText(/паттерн/i)) as HTMLInputElement;
    expect(patternInput.value).toBe('Someone');

    fireEvent.click(screen.getByRole('button', { name: /добавить/i }));
    await waitFor(() => expect(screen.queryByLabelText(/паттерн/i)).not.toBeInTheDocument());
  });
});
