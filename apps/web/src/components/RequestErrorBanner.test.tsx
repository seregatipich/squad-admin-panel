// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RequestErrorBanner } from './RequestErrorBanner';

afterEach(cleanup);

it('shows the reason and retries on demand', () => {
  const onRetry = vi.fn();
  render(<RequestErrorBanner message="Сервер вернул ошибку (код 500)." onRetry={onRetry} />);

  expect(screen.getByText('Не удалось выполнить запрос')).toBeInTheDocument();
  expect(screen.getByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});
