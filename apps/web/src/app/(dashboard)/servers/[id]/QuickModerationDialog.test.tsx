// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BAN_SUBJECT_OPTIONS, QuickModerationDialog } from './QuickModerationDialog';

afterEach(() => {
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

/** Выставить точный набор отмеченных видов: кликает только чекбоксы с неверным состоянием. */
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
    // По умолчанию отмечен EOS — срок виден.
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
    // Только вид-правило — срок бана не предлагается.
    expect(screen.queryByLabelText(/срок бана/i)).toBeNull();
  });
});

describe('QuickModerationDialog redesign', () => {
  it('opens ban and warn at lg width and keeps kick compact', async () => {
    const { container } = renderDialog('ban');
    await screen.findByLabelText(subjectLabel('eos'));
    expect(container.querySelector('dialog')?.className).toContain('max-w-[860px]');
    cleanup();

    // Warn is lg too: the template list must fit without scrolling the form.
    const warn = renderDialog('warn');
    await screen.findByLabelText(/причина/i);
    expect(warn.container.querySelector('dialog')?.className).toContain('max-w-[860px]');
    cleanup();

    const kick = renderDialog('kick');
    await screen.findByLabelText(/причина/i);
    expect(kick.container.querySelector('dialog')?.className).toContain('max-w-[420px]');
  });

  it('tints each checked subject tile with its own color and hatch', async () => {
    renderDialog('ban');
    const eosBox = (await screen.findByLabelText(subjectLabel('eos'))) as HTMLInputElement;
    const nickBox = screen.getByLabelText(subjectLabel('nick')) as HTMLInputElement;
    expect(eosBox.closest('label')?.className).toContain('text-accent-ink');
    expect(eosBox.closest('label')?.className).toContain('hatch');

    checkOnly('nick');
    const nickTile = nickBox.closest('label');
    expect(nickTile?.className).toContain('text-purple-300');
    expect(nickTile?.className).toContain('hatch');
  });

  it('fills the reason from a quick chip and toggles it back off', async () => {
    renderDialog('ban');
    await screen.findByLabelText(subjectLabel('eos'));
    const chip = screen.getByRole('button', { name: 'Читы' });
    const reason = screen.getByLabelText(/причина/i) as HTMLTextAreaElement;

    fireEvent.click(chip);
    expect(reason.value).toBe('Читы');
    expect(chip.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(chip);
    expect(reason.value).toBe('');
  });

  it('heats long duration tiles to warn and Пермач to hatched crit', async () => {
    const { container } = renderDialog('ban');
    await screen.findByLabelText(subjectLabel('eos'));

    fireEvent.click(screen.getByRole('button', { name: '7 дней' }));
    expect(screen.getByRole('button', { name: '7 дней' }).className).toContain('text-warn-ink');

    fireEvent.click(screen.getByRole('button', { name: 'Пермач' }));
    expect(screen.getByRole('button', { name: 'Пермач' }).className).toContain('text-crit-ink');
    // Плашка-предупреждение о пермаче получила плотную штриховку.
    expect(container.querySelector('.hatch-dense')).toBeTruthy();
  });
});
