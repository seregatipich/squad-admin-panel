// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PublicError from './error';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('граница ошибки публичной части', () => {
  it('предлагает повторить и вызывает reset по кнопке', () => {
    const reset = vi.fn();
    render(<PublicError error={new Error('boom')} reset={reset} />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Страница не открылась');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('не показывает игроку идентификатор ошибки', () => {
    const error = Object.assign(new Error('boom'), { digest: 'f00d42' });
    render(<PublicError error={error} reset={vi.fn()} />);

    expect(screen.queryByText('f00d42')).not.toBeInTheDocument();
    expect(console.error).toHaveBeenCalledWith(error);
  });
});
