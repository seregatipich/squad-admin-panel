// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { triggerPermach } from '@/lib/permach';
import {
  BAN_SUBJECT_OPTIONS,
  QuickModerationDialog,
  truncateReason,
} from './QuickModerationDialog';

vi.mock('@/lib/permach', () => ({ triggerPermach: vi.fn() }));

afterEach(() => {
  vi.mocked(triggerPermach).mockClear();
  cleanup();
  vi.unstubAllGlobals();
});

const TARGET = { playerId: 'p-1', name: 'ProCheater' };
const ALL_PERMS = ['mod:warn', 'mod:kick', 'mod:ban_temp', 'mod:ban_perm'];

/**
 * fetch stub: the dialog GETs message-templates on open and POSTs the bulk
 * endpoint on submit. `bulkBody` answers the POST; templates answer `[]`.
 */
function stubFetch(bulkBody: unknown = { applied: 1, failed: 0, results: [] }) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('message-templates')) {
      return Promise.resolve(new Response('[]', { status: 200 }));
    }
    void init;
    return Promise.resolve(new Response(JSON.stringify(bulkBody), { status: 200 }));
  });
}

function renderDialog(action: 'warn' | 'kick' | 'ban' = 'ban', banSubject?: 'nick') {
  return render(
    <QuickModerationDialog
      serverId="srv-1"
      request={{ action, target: TARGET, ...(banSubject ? { banSubject } : {}) }}
      permissions={ALL_PERMS}
      onClose={() => {}}
      onApplied={() => {}}
    />,
  );
}

const subjectLabel = (value: string) =>
  BAN_SUBJECT_OPTIONS.find((o) => o.value === value)?.label ?? value;

function checkOnly(...subjects: string[]) {
  const checked = new Set(subjects);
  for (const o of BAN_SUBJECT_OPTIONS) {
    const box = screen.getByLabelText(o.label) as HTMLInputElement;
    if (checked.has(o.value) !== box.checked) fireEvent.click(box);
  }
}

describe('QuickModerationDialog ban subject', () => {
  it('offers EOS/Steam/nick/IP checkboxes for a ban, none for kick', async () => {
    renderDialog('ban');
    for (const o of BAN_SUBJECT_OPTIONS) {
      expect(await screen.findByLabelText(o.label)).toBeTruthy();
    }
    cleanup();

    renderDialog('kick');
    expect(screen.queryByText(/что банить/i)).toBeNull();
  });

  it('hides the duration picker once only rule kinds stay checked', async () => {
    renderDialog('ban');
    expect(await screen.findByLabelText(/срок бана/i)).toBeTruthy();

    checkOnly('nick');
    expect(screen.queryByLabelText(/срок бана/i)).toBeNull();
    expect(screen.getByText(/до смены ника\/IP/i)).toBeTruthy();

    checkOnly('nick', 'ip');
    expect(screen.queryByLabelText(/срок бана/i)).toBeNull();
  });

  it('posts ban_subject and no permanent length requirement for a nick ban', async () => {
    const fetchMock = stubFetch();
    vi.stubGlobal('fetch', fetchMock);
    const onApplied = vi.fn();
    render(
      <QuickModerationDialog
        serverId="srv-1"
        request={{ action: 'ban', target: TARGET }}
        permissions={ALL_PERMS}
        onClose={() => {}}
        onApplied={onApplied}
      />,
    );
    await screen.findByLabelText(subjectLabel('eos'));
    checkOnly('nick');
    fireEvent.change(screen.getByLabelText(/причина/i), {
      target: { value: 'оскорбления в нике' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^забанить$/i }));

    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('moderation-actions/bulk'),
    );
    expect(call).toBeDefined();
    const body = JSON.parse(String((call?.[1] as RequestInit).body));
    expect(body).toMatchObject({
      action_type: 'ban',
      ban_subject: 'nick',
      reason: 'оскорбления в нике',
      confirm_bulk: true,
    });
  });

  it('surfaces ip_missing for an IP ban against a player without a recorded address', async () => {
    const fetchMock = stubFetch({
      applied: 0,
      failed: 1,
      results: [{ player_id: 'p-1', status: 'failed', error: 'ip_missing' }],
    });
    vi.stubGlobal('fetch', fetchMock);
    renderDialog('ban');
    await screen.findByLabelText(subjectLabel('eos'));
    checkOnly('ip');
    fireEvent.change(screen.getByLabelText(/причина/i), { target: { value: 'r' } });
    fireEvent.click(screen.getByRole('button', { name: /^забанить$/i }));

    await waitFor(() => expect(screen.getByText(/нет записанного ip/i)).toBeTruthy());
  });

  it('preselects the ban subject from the request («Забанить по нику» из карточки)', async () => {
    renderDialog('ban', 'nick');
    const nick = (await screen.findByLabelText(subjectLabel('nick'))) as HTMLInputElement;
    const eos = screen.getByLabelText(subjectLabel('eos')) as HTMLInputElement;
    expect(nick.checked).toBe(true);
    expect(eos.checked).toBe(false);
    expect(screen.queryByLabelText(/срок бана/i)).toBeNull();
  });
});

describe('QuickModerationDialog — несколько видов бана', () => {
  function stubBulkSequence(...answers: Array<() => Response>) {
    const queue = [...answers];
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes('message-templates')) {
        return Promise.resolve(new Response('[]', { status: 200 }));
      }
      const next = queue.shift();
      if (!next) throw new Error('unexpected extra bulk POST');
      return Promise.resolve(next());
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  const appliedBody = () =>
    new Response(
      JSON.stringify({
        applied: 1,
        failed: 0,
        results: [{ player_id: 'p-1', status: 'applied' }],
      }),
      { status: 200 },
    );

  async function submitTwoSubjects(onApplied: () => void) {
    render(
      <QuickModerationDialog
        serverId="srv-1"
        request={{ action: 'ban', target: TARGET }}
        permissions={ALL_PERMS}
        onClose={() => {}}
        onApplied={onApplied}
      />,
    );
    await screen.findByLabelText(subjectLabel('eos'));
    checkOnly('eos', 'steam');
    fireEvent.change(screen.getByLabelText(/причина/i), { target: { value: 'читы' } });
    fireEvent.click(screen.getByRole('button', { name: /^забанить$/i }));
  }

  it('malformed answer for the second subject still reports the applied first one', async () => {
    const fetchMock = stubBulkSequence(
      appliedBody,
      () => new Response('{"oops":1}', { status: 200 }),
    );
    const onApplied = vi.fn();
    await submitTwoSubjects(onApplied);

    expect(await screen.findByText(/Часть видов не применилась/)).toBeTruthy();
    const posts = fetchMock.mock.calls.filter(([url]) => String(url).includes('bulk'));
    expect(posts).toHaveLength(2);
  });

  it('a malformed answer for the first subject does not skip the second', async () => {
    const fetchMock = stubBulkSequence(
      () => new Response('{"oops":1}', { status: 200 }),
      appliedBody,
    );
    const onApplied = vi.fn();
    await submitTwoSubjects(onApplied);

    expect(await screen.findByText(/Часть видов не применилась/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('bulk'))).toHaveLength(2);
  });

  it('a dropped connection on one subject does not abandon the rest', async () => {
    const queue: Array<() => Promise<Response>> = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Promise.resolve(appliedBody()),
    ];
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes('message-templates')) {
        return Promise.resolve(new Response('[]', { status: 200 }));
      }
      return (queue.shift() as () => Promise<Response>)();
    });
    vi.stubGlobal('fetch', fetchMock);
    const onApplied = vi.fn();
    await submitTwoSubjects(onApplied);

    expect(await screen.findByText(/Часть видов не применилась/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('bulk'))).toHaveLength(2);
  });

  it('regression: a partly applied ban keeps the warning on screen and refreshes the list only on close', async () => {
    stubBulkSequence(appliedBody, () => new Response('{"oops":1}', { status: 200 }));
    const onApplied = vi.fn();
    await submitTwoSubjects(onApplied);

    expect(await screen.findByText(/Часть видов не применилась/)).toBeTruthy();
    expect(onApplied).not.toHaveBeenCalled();
    // The retry button is gone: sending again would re-apply the subject that already went through.
    expect(screen.queryByRole('button', { name: /^забанить$/i })).toBeNull();

    // Крестик AlertDialog тоже «Закрыть» — жмём кнопку в подвале (последнюю).
    fireEvent.click(screen.getAllByRole('button', { name: /^закрыть$/i }).at(-1) as HTMLElement);
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  it('refreshes the list when a partly applied ban is dismissed with Отмена', async () => {
    stubBulkSequence(appliedBody, () => new Response('{"oops":1}', { status: 200 }));
    const onApplied = vi.fn();
    await submitTwoSubjects(onApplied);

    await screen.findByText(/Часть видов не применилась/);
    fireEvent.click(screen.getAllByRole('button', { name: /^отмена$/i }).at(-1) as HTMLElement);
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open with the error when every subject fails', async () => {
    stubBulkSequence(
      () => new Response('{"oops":1}', { status: 200 }),
      () => new Response('{"oops":1}', { status: 200 }),
    );
    const onApplied = vi.fn();
    await submitTwoSubjects(onApplied);

    expect(await screen.findByText(/Некорректный ответ сервера/)).toBeTruthy();
    expect(onApplied).not.toHaveBeenCalled();
  });
});

describe('QuickModerationDialog layout and templates', () => {
  const TEMPLATE = {
    id: 't-1',
    title: 'Правила',
    body: '{player}, правила сервера {server}: без читов',
    category: 'warn',
    locale: 'ru',
    sort_order: 0,
    is_enabled: true,
    created_by: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };

  function stubTemplates(...templates: Array<typeof TEMPLATE>) {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(templates.length > 0 ? templates : [TEMPLATE]), {
            status: 200,
          }),
        ),
      ),
    );
  }

  function renderWithServerName(serverName: string | undefined) {
    return render(
      <QuickModerationDialog
        serverId="srv-1"
        {...(serverName ? { serverName } : {})}
        request={{ action: 'warn', target: TARGET }}
        permissions={ALL_PERMS}
        onClose={() => {}}
        onApplied={() => {}}
      />,
    );
  }

  it('puts the reason field before the template list', async () => {
    stubTemplates();
    renderWithServerName('Deadline Training');
    const templates = await screen.findByRole('list', { name: /шаблоны сообщений/i });
    const reason = screen.getByLabelText(/причина/i);
    expect(
      reason.compareDocumentPosition(templates) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('fills {player} and {server} from the target and the server name when a template is picked', async () => {
    stubTemplates();
    renderWithServerName('Deadline Training');
    fireEvent.click(await screen.findByRole('button', { name: /правила/i }));
    expect((screen.getByLabelText(/причина/i) as HTMLTextAreaElement).value).toBe(
      'ProCheater, правила сервера Deadline Training: без читов',
    );
  });

  it('puts a multi-line template into the reason as one line, which AdminKick and AdminBan require', async () => {
    stubTemplates({ ...TEMPLATE, body: '{player}, правила сервера:\r\n  без читов\nбез багов' });
    renderWithServerName('Deadline Training');
    fireEvent.click(await screen.findByRole('button', { name: /правила/i }));
    expect((screen.getByLabelText(/причина/i) as HTMLTextAreaElement).value).toBe(
      'ProCheater, правила сервера: без читов без багов',
    );
  });

  it('does not offer a {server} template when the server name is unknown', async () => {
    stubTemplates();
    renderWithServerName(undefined);
    await screen.findByLabelText(/причина/i);
    expect(await screen.findByText(/ни один из шаблонов не подходит/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /правила/i })).not.toBeInTheDocument();
  });

  it('opens the ban form wide and keeps warn and kick compact', async () => {
    stubTemplates();
    const ban = renderDialog('ban');
    await screen.findByLabelText(subjectLabel('eos'));
    expect(ban.container.querySelector('dialog')?.className).toContain('max-w-[860px]');
    cleanup();

    const warn = renderDialog('warn');
    await screen.findByLabelText(/причина/i);
    expect(warn.container.querySelector('dialog')?.className).toContain('max-w-[420px]');
  });
});

describe('QuickModerationDialog permach effect', () => {
  const appliedRow = { player_id: 'p-1', status: 'applied' };
  const failedRow = { player_id: 'p-1', status: 'failed', error: 'target_offline' };
  const answer = (row: object) => () =>
    new Response(JSON.stringify({ applied: 1, failed: 0, results: [row] }), { status: 200 });

  function stubBulk(...answers: Array<() => Response | Promise<Response>>) {
    const queue = [...answers];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).includes('message-templates')) {
          return Promise.resolve(new Response('[]', { status: 200 }));
        }
        const next = queue.shift();
        if (!next) throw new Error('unexpected extra bulk POST');
        return Promise.resolve(next());
      }),
    );
  }

  async function banWith(subjects: string[], length: string | null) {
    renderDialog('ban');
    await screen.findByLabelText(subjectLabel('eos'));
    if (length) fireEvent.click(screen.getByRole('button', { name: length }));
    checkOnly(...subjects);
    fireEvent.change(screen.getByLabelText(/причина/i), { target: { value: 'читы' } });
    fireEvent.click(screen.getByRole('button', { name: /^забанить$/i }));
  }

  const settled = () => waitFor(() => expect(fetch).toHaveBeenCalled());

  it('fires once a permanent EOS ban is reported applied', async () => {
    stubBulk(answer(appliedRow));
    await banWith(['eos'], 'Навсегда');
    await waitFor(() => expect(triggerPermach).toHaveBeenCalledTimes(1));
  });

  it('fires for a permanent Steam ban', async () => {
    stubBulk(answer(appliedRow));
    await banWith(['steam'], 'Навсегда');
    await waitFor(() => expect(triggerPermach).toHaveBeenCalledTimes(1));
  });

  it('fires once, not once per subject, when EOS and Steam are both applied', async () => {
    stubBulk(answer(appliedRow), answer(appliedRow));
    await banWith(['eos', 'steam'], 'Навсегда');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(triggerPermach).toHaveBeenCalledTimes(1);
  });

  it('does not fire before the API has answered', async () => {
    let release: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    stubBulk(() => pending);
    await banWith(['eos'], 'Навсегда');
    await settled();
    expect(triggerPermach).not.toHaveBeenCalled();

    release(answer(appliedRow)());
    await waitFor(() => expect(triggerPermach).toHaveBeenCalledTimes(1));
  });

  it('does not fire for a temporary ban', async () => {
    stubBulk(answer(appliedRow));
    await banWith(['eos'], '7 дней');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(triggerPermach).not.toHaveBeenCalled();
  });

  it('does not fire when the permanent ban failed for the target', async () => {
    stubBulk(answer(failedRow));
    await banWith(['eos'], 'Навсегда');
    await screen.findByText(/игрок не в сети/i);
    expect(triggerPermach).not.toHaveBeenCalled();
  });

  it('does not fire when the request is refused or the answer is malformed', async () => {
    stubBulk(() => new Response('{"error":"forbidden"}', { status: 403 }));
    await banWith(['eos'], 'Навсегда');
    await screen.findByText(/недостаточно прав/i);
    expect(triggerPermach).not.toHaveBeenCalled();
    cleanup();

    stubBulk(() => new Response('{"oops":1}', { status: 200 }));
    await banWith(['eos'], 'Навсегда');
    await screen.findByText(/некорректный ответ сервера/i);
    expect(triggerPermach).not.toHaveBeenCalled();
  });

  it('does not fire for rule subjects (nick, IP) even with the permanent length picked', async () => {
    stubBulk(answer(appliedRow), answer(appliedRow));
    await banWith(['nick', 'ip'], 'Навсегда');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(triggerPermach).not.toHaveBeenCalled();
  });

  it('fires for the account subject that was applied even if the rule subject failed', async () => {
    stubBulk(answer(appliedRow), answer(failedRow));
    await banWith(['eos', 'nick'], 'Навсегда');
    await screen.findByText(/часть видов не применилась/i);
    expect(triggerPermach).toHaveBeenCalledTimes(1);
  });

  it('does not fire when only the rule subject was applied and the account subject failed', async () => {
    stubBulk(answer(failedRow), answer(appliedRow));
    await banWith(['eos', 'nick'], 'Навсегда');
    await screen.findByText(/часть видов не применилась/i);
    expect(triggerPermach).not.toHaveBeenCalled();
  });

  it('does not fire for warn or kick', async () => {
    for (const action of ['warn', 'kick'] as const) {
      stubBulk(answer(appliedRow));
      renderDialog(action);
      fireEvent.change(await screen.findByLabelText(/причина/i), { target: { value: 'r' } });
      fireEvent.click(
        screen.getByRole('button', { name: action === 'warn' ? /^предупредить$/i : /^кик$/i }),
      );
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      cleanup();
    }
    expect(triggerPermach).not.toHaveBeenCalled();
  });

  it('shows the «Пермач» banner only for a permanent account-level ban', async () => {
    renderDialog('ban');
    await screen.findByLabelText(subjectLabel('eos'));
    expect(screen.queryByText('Пермач')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Навсегда' }));
    expect(screen.getByText('Пермач')).toBeTruthy();

    checkOnly('nick');
    expect(screen.queryByText('Пермач')).toBeNull();
  });
});

describe('truncateReason', () => {
  it('leaves a short text alone', () => {
    expect(truncateReason('читы')).toBe('читы');
  });

  it('cuts to 300 UTF-16 units, the limit the field and the API both count', () => {
    expect(truncateReason('а'.repeat(500))).toHaveLength(300);
  });

  it('does not leave half of a surrogate pair at the cut', () => {
    const text = `${'а'.repeat(299)}😀 хвост`;
    const cut = truncateReason(text);
    expect(cut).toBe('а'.repeat(299));
    expect(cut.charCodeAt(cut.length - 1)).toBe('а'.charCodeAt(0));
  });

  it('keeps a whole pair that fits', () => {
    const text = `${'а'.repeat(298)}😀хвост`;
    expect(truncateReason(text)).toBe(`${'а'.repeat(298)}😀`);
  });
});
