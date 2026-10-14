// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MeError from './error';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('граница ошибки личного кабинета', () => {
  it('предлагает повторить и вызывает reset по кнопке', () => {
    const reset = vi.fn();
    render(<MeError error={new Error('boom')} reset={reset} />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Кабинет не открылся');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('пишет причину сбоя в консоль, а не на экран', () => {
    const error = new Error('secret internals');
    render(<MeError error={error} reset={vi.fn()} />);

    expect(console.error).toHaveBeenCalledWith(error);
    expect(screen.queryByText(/secret internals/)).not.toBeInTheDocument();
  });
});
