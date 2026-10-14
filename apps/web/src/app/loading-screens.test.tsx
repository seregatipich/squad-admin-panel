// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import MeLoading from './(me)/loading';
import PublicLoading from './(public)/loading';

afterEach(cleanup);

describe('экраны ожидания личного кабинета и публичной части', () => {
  it('кабинет называет, что загружается, и не добавляет заголовок страницы', () => {
    render(<MeLoading />);

    expect(screen.getByText('Загружаем кабинет')).toBeInTheDocument();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('публичная часть называет, что загружается, и не добавляет заголовок страницы', () => {
    render(<PublicLoading />);

    expect(screen.getByText('Загружаем страницу')).toBeInTheDocument();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});
