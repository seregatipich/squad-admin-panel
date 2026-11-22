// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilterDrawer, LoadMoreFooter, PeriodFields, ServerFilter } from './ListControls';

afterEach(cleanup);

const PRESETS = [
  { value: 'day', label: 'Сутки' },
  { value: 'week', label: 'Неделя' },
  { value: 'custom', label: 'Свой период' },
] as const;

/** DateField (BUG-12) принимает «дд.мм.гггг» и сообщает дату при уходе фокуса. */
function typeDate(input: HTMLElement, iso: string) {
  fireEvent.change(input, { target: { value: iso.split('-').reverse().join('.') } });
  fireEvent.blur(input);
}

describe('PeriodFields', () => {
  it('reports the chosen preset', () => {
    const onChange = vi.fn();
    render(
      <PeriodFields
        presets={PRESETS}
        filters={{ preset: 'day', from: '', to: '' }}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'week' } });

    expect(onChange).toHaveBeenCalledWith({ preset: 'week' });
  });

  it('hides the day pickers for a fixed preset', () => {
    render(
      <PeriodFields
        presets={PRESETS}
        filters={{ preset: 'week', from: '', to: '' }}
        onChange={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText('С')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('По')).not.toBeInTheDocument();
  });

  it('shows both day pickers for the custom preset and reports each edit on its own', () => {
    const onChange = vi.fn();
    render(
      <PeriodFields
        presets={PRESETS}
        filters={{ preset: 'custom', from: '2026-07-01', to: '2026-07-14' }}
        onChange={onChange}
      />,
    );

    expect(screen.getByLabelText('С')).toHaveValue('01.07.2026');
    expect(screen.getByLabelText('По')).toHaveValue('14.07.2026');

    typeDate(screen.getByLabelText('С'), '2026-07-05');
    typeDate(screen.getByLabelText('По'), '2026-07-10');

    expect(onChange).toHaveBeenNthCalledWith(1, { from: '2026-07-05' });
    expect(onChange).toHaveBeenNthCalledWith(2, { to: '2026-07-10' });
  });
});

describe('ServerFilter', () => {
  const servers = [
    { id: 'aaaaaaaa-1', display_name: 'Альфа', slug: 'alpha' },
    { id: 'bbbbbbbb-2', display_name: null, slug: 'bravo' },
    { id: 'cccccccc-3', display_name: null, slug: null },
  ];

  it('says so when there are no servers', () => {
    render(<ServerFilter servers={[]} selected={[]} onChange={vi.fn()} />);

    expect(screen.getByText('Нет доступных серверов')).toBeInTheDocument();
  });

  it('labels a server by display name, then slug, then the short id', () => {
    render(<ServerFilter servers={servers} selected={[]} onChange={vi.fn()} />);

    expect(screen.getByRole('checkbox', { name: 'Альфа' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'bravo' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'cccccccc' })).toBeInTheDocument();
  });

  it('adds a server to the selection and removes it again', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ServerFilter servers={servers} selected={['bbbbbbbb-2']} onChange={onChange} />,
    );
    expect(screen.getByRole('checkbox', { name: 'bravo' })).toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Альфа' }));
    expect(onChange).toHaveBeenLastCalledWith(['bbbbbbbb-2', 'aaaaaaaa-1']);

    rerender(<ServerFilter servers={servers} selected={['bbbbbbbb-2']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'bravo' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe('LoadMoreFooter', () => {
  it('offers another page while there is one', () => {
    const onLoadMore = vi.fn();
    render(<LoadMoreFooter hasMore loadingMore={false} onLoadMore={onLoadMore} endLabel="Всё" />);

    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));

    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Всё')).not.toBeInTheDocument();
  });

  it('shows the end label once the list is exhausted', () => {
    render(
      <LoadMoreFooter hasMore={false} loadingMore={false} onLoadMore={vi.fn()} endLabel="Всё" />,
    );

    expect(screen.getByText('Всё')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows nothing at the end when no end label is given', () => {
    const { container } = render(
      <LoadMoreFooter hasMore={false} loadingMore={false} onLoadMore={vi.fn()} />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('draws the card divider only when bordered', () => {
    const { container, rerender } = render(
      <LoadMoreFooter hasMore loadingMore={false} onLoadMore={vi.fn()} />,
    );
    expect(container.firstElementChild).not.toHaveClass('border-t');

    rerender(<LoadMoreFooter hasMore loadingMore={false} onLoadMore={vi.fn()} bordered />);
    expect(container.firstElementChild).toHaveClass('border-t');
  });
});

describe('FilterDrawer', () => {
  it('shows the filters in a dialog and closes it from the footer button', () => {
    const onClose = vi.fn();
    render(
      <FilterDrawer open onClose={onClose}>
        <p>Содержимое фильтров</p>
      </FilterDrawer>,
    );

    expect(screen.getByText('Содержимое фильтров')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
