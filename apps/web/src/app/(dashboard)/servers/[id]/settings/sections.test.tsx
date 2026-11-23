// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { SectionPicker, withCode } from './sections';

// Только свои шпионы: `vi.restoreAllMocks()` в общем воркере (`isolate: false`) снял бы и чужие.
const spies: MockInstance[] = [];
afterEach(() => {
  cleanup();
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** Разделы страницы в DOM; `tops` — верх каждого раздела относительно окна. */
function renderWithSections(tops: Record<string, number>) {
  return render(
    <>
      <SectionPicker />
      {Object.keys(tops).map((key) => (
        <section key={key} id={`settings-${key}`} />
      ))}
    </>,
  );
}

function mockTops(tops: Record<string, number>) {
  spies.push(
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const top = tops[this.id.replace('settings-', '')] ?? 0;
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top } as DOMRect;
    }),
  );
}

describe('withCode', () => {
  it('wraps technical names in <code> and keeps the text as is', () => {
    const text =
      'worker-rcon читает SquadGame*.log через tail -F, ключ — в ~/.ssh/authorized_keys, нужно право config:edit.';
    const { container } = render(<p>{withCode(text)}</p>);
    expect(container.textContent).toBe(text);
    expect(Array.from(container.querySelectorAll('code')).map((code) => code.textContent)).toEqual([
      'worker-rcon',
      'SquadGame*.log',
      'tail -F',
      '~/.ssh/authorized_keys',
      'config:edit',
    ]);
  });

  it('returns plain text when there is nothing technical', () => {
    expect(withCode('Лицензия привязана и применена.')).toBe('Лицензия привязана и применена.');
  });
});

describe('SectionPicker', () => {
  it('is labelled «Подраздел» with a visible caption, apart from the server section button', () => {
    render(<SectionPicker />);
    const select = screen.getByRole('combobox', { name: 'Подраздел' });
    expect(select).toHaveValue('connection');
    expect(screen.getByText('Подраздел')).not.toHaveClass('sr-only');
  });

  it('selects the first subsection at the very top, even while every section still sits at the top', async () => {
    // Разделы ещё не догрузились: верх у всех на линии чтения. Раньше выбиралась «Опасная зона».
    const tops = { connection: 0, logs: 0, game: 0, admins: 0, tags: 0, danger: 0 };
    mockTops(tops);
    renderWithSections(tops);
    // Дать пересчёту (requestAnimationFrame) отработать: initial state и так «connection».
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.getByRole('combobox', { name: 'Подраздел' })).toHaveValue('connection');
  });

  it('follows the scroll position below the top', async () => {
    const tops = { connection: -900, logs: -300, game: 100, admins: 700, tags: 1300, danger: 1500 };
    mockTops(tops);
    renderWithSections(tops);
    // Прокрутка на 900px посреди длинной страницы (happy-dom не считает раскладку).
    spies.push(
      vi.spyOn(window, 'scrollY', 'get').mockReturnValue(900),
      vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(5000),
    );
    window.dispatchEvent(new Event('scroll'));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Подраздел' })).toHaveValue('game'),
    );
  });
});
