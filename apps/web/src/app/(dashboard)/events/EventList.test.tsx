// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventList } from './EventList';
import type { EventListItem } from './helpers';

afterEach(cleanup);

function event(overrides: Partial<EventListItem> = {}): EventListItem {
  return {
    event_id: '11111111-2222-3333-4444-555555555555',
    server_id: 'srv-12345678',
    server_name: 'Альфа сервер',
    server_slug: 'alpha',
    occurred_at: '2026-07-14T12:00:00.000Z',
    kind: 'player.connected',
    version: 1,
    actor_kind: 'player',
    actor_id: 'p1',
    actor_nickname: 'Рэмбо',
    correlation_id: null,
    ...overrides,
  };
}

function renderList(overrides: Partial<Parameters<typeof EventList>[0]> = {}) {
  const props = {
    items: [event()],
    loading: false,
    failed: false,
    filtersApplied: false,
    showServer: true,
    onSelect: vi.fn(),
    onResetFilters: vi.fn(),
    ...overrides,
  };
  const view = render(<EventList {...props} />);
  return { ...props, ...view };
}

describe('EventList', () => {
  it('shows a skeleton while the first page loads', () => {
    renderList({ items: [], loading: true });

    expect(screen.getByText('Загружаем журнал событий')).toBeInTheDocument();
  });

  it('hides the «Идентификатор» column until «Колонки ▾» turns it on (P2-10)', () => {
    const { rerender, ...props } = renderList();
    expect(screen.queryByRole('columnheader', { name: 'Идентификатор' })).toBeNull();

    rerender(<EventList {...props} showId />);
    expect(screen.getByRole('columnheader', { name: 'Идентификатор' })).toBeInTheDocument();
    expect(screen.getByTitle('11111111-2222-3333-4444-555555555555')).toHaveTextContent('11111111');
  });

  it('keeps showing the rows while a refresh is running', () => {
    renderList({ loading: true });

    expect(screen.getByRole('table', { name: 'События' })).toBeInTheDocument();
  });

  it('draws nothing for an empty list after a failed request', () => {
    const { container } = renderList({ items: [], failed: true });

    expect(container).toBeEmptyDOMElement();
  });

  it('says there are no events yet when nothing is filtered', () => {
    renderList({ items: [] });

    expect(screen.getByText('Событий пока нет')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сбросить фильтр' })).not.toBeInTheDocument();
  });

  it('offers a filter reset when the filters hide every event', () => {
    const { onResetFilters } = renderList({ items: [], filtersApplied: true });

    expect(screen.getByText('Ничего не нашлось')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтр' }));

    expect(onResetFilters).toHaveBeenCalledTimes(1);
  });

  it('shows the short event id, the actor and the server name', () => {
    renderList();

    // §2.D: идентификатор ушёл из колонки в подсказку бейджа типа.
    expect(screen.getByTitle(/^ID события 11111111/)).toBeInTheDocument();
    expect(screen.getByText('Рэмбо')).toBeInTheDocument();
    expect(screen.getByText('Альфа сервер')).toBeInTheDocument();
  });

  it('shows a dash for an event without an actor', () => {
    renderList({
      items: [
        event({ actor_nickname: null }),
        event({ event_id: '22222222-2222-2222-2222-222222222222', actor_nickname: 'Рэмбо' }),
      ],
    });

    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('hides the «Кто» column when no event in the list has an actor', () => {
    renderList({ items: [event({ actor_nickname: null })] });

    expect(screen.queryByRole('columnheader', { name: 'Кто' })).not.toBeInTheDocument();
  });

  it('hides the server column when the list is already scoped to one server', () => {
    renderList({ showServer: false });

    expect(screen.queryByRole('columnheader', { name: 'Сервер' })).not.toBeInTheDocument();
    expect(screen.queryByText('Альфа сервер')).not.toBeInTheDocument();
  });

  it('opens the envelope of the clicked event', () => {
    const item = event();
    const { onSelect } = renderList({ items: [item] });

    fireEvent.click(screen.getByTitle('Показать конверт события 11111111'));

    expect(onSelect).toHaveBeenCalledWith(item);
  });

  it.each([
    ['server.crashed', 'text-crit-ink'],
    ['backup.failed', 'text-crit-ink'],
    // §2.D: вход, выход и матч — нейтральные бейджи со значком, цвет только у сбоев.
    ['player.connected', 'text-ink-2'],
    ['match.started', 'text-ink-2'],
    ['player.disconnected', 'text-ink-2'],
    ['match.ended', 'text-ink-2'],
    ['banname.matched', 'text-warn-ink'],
    ['config.saved', 'text-ink-2'],
  ])('tones the badge of %s with %s', (kind, toneClass) => {
    renderList({ items: [event({ kind })] });

    const badge = screen.getAllByRole('cell')[1]?.firstElementChild as HTMLElement;
    expect(badge).toHaveClass(toneClass);
  });
});
