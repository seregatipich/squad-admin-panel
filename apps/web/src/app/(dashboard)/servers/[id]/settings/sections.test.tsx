// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SectionPicker, withCode } from './sections';

afterEach(cleanup);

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
});
