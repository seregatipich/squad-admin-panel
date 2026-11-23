// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PageHeader } from './PageHeader';

afterEach(cleanup);

describe('PageHeader subtitleDetails', () => {
  it('keeps the subtitle on one line and reveals the explanation under ⓘ', () => {
    render(
      <PageHeader title="Флаги чата" subtitle="Суть в одну строку." subtitleDetails="Пояснение." />,
    );
    const more = screen.getByRole('button', { name: 'Подробнее' });
    expect(screen.getByText('Суть в одну строку.')).toBeVisible();
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Пояснение.')).not.toBeVisible();
    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Пояснение.')).toBeVisible();
  });

  it('renders a plain subtitle without the button when there is nothing to explain', () => {
    render(<PageHeader title="Заметки" subtitle="Одна строка." />);
    expect(screen.getByText('Одна строка.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Подробнее' })).not.toBeInTheDocument();
  });
});
