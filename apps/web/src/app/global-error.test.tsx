// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GlobalError from './global-error';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('глобальная граница ошибки', () => {
  it('сообщает по-русски, что приложение не загрузилось, и предлагает повторить', () => {
    const reset = vi.fn();
    render(<GlobalError error={new Error('layout failed')} reset={reset} />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Панель недоступна');
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось загрузить приложение');

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('показывает идентификатор записи, когда Next.js его дал', () => {
    const error = Object.assign(new Error('boom'), { digest: 'f00d42' });
    render(<GlobalError error={error} reset={vi.fn()} />);
    expect(screen.getByText('f00d42')).toBeInTheDocument();
  });

  it('пишет ошибку в консоль для диагностики', () => {
    const error = new Error('layout failed');
    render(<GlobalError error={error} reset={vi.fn()} />);
    expect(console.error).toHaveBeenCalledWith(error);
  });
});
