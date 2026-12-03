// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
}));
vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn(() => Promise.resolve({ items: [] })),
}));

import { apiFetch } from '@/lib/api';
import { PALETTE_OPEN_EVENT } from '@/lib/commandPalette';
import { CommandPalette } from './CommandPalette';

const PERMISSIONS = ['server:view', 'user:view', 'host:view'];

function renderPalette() {
  return render(<CommandPalette permissions={PERMISSIONS} />);
}

/** Opens the palette the way the top bar's search field does. */
async function open() {
  await act(async () => {
    window.dispatchEvent(new Event(PALETTE_OPEN_EVENT));
  });
}

afterEach(() => {
  cleanup();
  push.mockReset();
});

describe('CommandPalette', () => {
  it('stays closed until asked', () => {
    renderPalette();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens on the top bar request and focuses the search field', async () => {
    renderPalette();
    await open();

    const dialog = screen.getByRole('dialog', { name: 'Командная панель' });
    expect(dialog).toBeInTheDocument();
    expect(dialog.className).toContain('max-sm:h-dvh');

    const field = screen.getByRole('combobox', { name: 'Командная панель: поиск' });
    await waitFor(() => expect(field).toHaveFocus());
  });

  it('exposes results as a listbox and marks the highlighted row', async () => {
    renderPalette();
    await open();

    const options = screen.getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[1]).toHaveAttribute('aria-selected', 'false');

    // The field points screen readers at the highlighted row rather than
    // moving focus, which is what keeps typing uninterrupted.
    const field = screen.getByRole('combobox', { name: 'Командная панель: поиск' });
    expect(field).toHaveAttribute('aria-activedescendant', options[0]!.id);
  });

  it('moves the highlight with the arrow keys', async () => {
    renderPalette();
    await open();

    const field = screen.getByRole('combobox', { name: 'Командная панель: поиск' });
    fireEvent.keyDown(field, { key: 'ArrowDown' });

    const options = screen.getAllByRole('option');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(field).toHaveAttribute('aria-activedescendant', options[1]!.id);
  });

  it('navigates to the chosen page and closes', async () => {
    renderPalette();
    await open();

    const first = screen.getAllByRole('option')[0]!;
    fireEvent.click(first);

    expect(push).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('closes on Escape and on a click outside the panel', async () => {
    renderPalette();
    await open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await open();
    fireEvent.click(screen.getByRole('dialog'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('searches players on GET /players?q= (there is no /players/search) and lists the hits', async () => {
    vi.mocked(apiFetch).mockImplementation(((path: string) =>
      Promise.resolve(
        path.startsWith('/api/v1/players?')
          ? {
              items: [
                {
                  id: 42,
                  steam_id: '76561198000000042',
                  eos_id: null,
                  last_name: 'Bobby',
                  steam_eos_conflict: false,
                  first_seen_at: '2026-01-01T00:00:00Z',
                  last_seen_at: '2026-01-02T00:00:00Z',
                },
              ],
              next_cursor: null,
            }
          : { items: [] },
      )) as typeof apiFetch);
    renderPalette();
    await open();

    fireEvent.change(screen.getByRole('combobox', { name: 'Командная панель: поиск' }), {
      target: { value: 'Bobby' },
    });

    expect(await screen.findByText('Bobby')).toBeInTheDocument();
    const paths = vi.mocked(apiFetch).mock.calls.map(([path]) => String(path));
    expect(paths).toContain('/api/v1/players?q=Bobby&limit=8');
    expect(paths.some((path) => path.includes('/players/search'))).toBe(false);
  });

  it('reports an empty search instead of showing a blank list', async () => {
    renderPalette();
    await open();

    const field = screen.getByRole('combobox', { name: 'Командная панель: поиск' });
    fireEvent.change(field, { target: { value: 'zzzzzzzz-нет-такой-страницы' } });

    expect(await screen.findByText('Ничего не найдено.')).toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  // Every row's hover handler must use its own index, not one shared mutable index (Enter opened the wrong destination).
  it('highlights the hovered row, not the last one', async () => {
    renderPalette();
    await open();

    const options = screen.getAllByRole('option');
    expect(options.length).toBeGreaterThan(2);
    fireEvent.mouseEnter(options[1]!);

    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('option').at(-1)).toHaveAttribute('aria-selected', 'false');
  });

  it('is a native modal dialog, so the page behind it is inert and Tab is trapped', async () => {
    renderPalette();
    await open();

    const dialog = screen.getByRole('dialog', { name: 'Командная панель' });
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog).toHaveAttribute('open');
  });

  it('returns focus to the element that opened the palette', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    renderPalette();
    await open();
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Командная панель: поиск' })).toHaveFocus(),
    );

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(opener).toHaveFocus();
    opener.remove();
  });
});
