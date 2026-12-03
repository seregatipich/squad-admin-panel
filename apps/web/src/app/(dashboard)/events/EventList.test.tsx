// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventRecord } from '@/lib/data/dto';
import { EventList } from './EventList';

afterEach(cleanup);

const SERVER = '019a7c3e-5b10-7a21-9c4d-1f2e3a4b5c61';

function event(
  overrides: Partial<EventRecord> = {},
  data: Record<string, unknown> = { name: 'Рэмбо' },
  ctx: Partial<EventRecord['payload']['ctx']> = {},
): EventRecord {
  return {
    server_id: SERVER,
    id: 4711,
    event_at: '2026-07-14T12:00:00.000123Z',
    event_type: 'PLAYER_CONNECTED',
    match_id: null,
    payload: {
      data,
      ctx: {
        match_id: null,
        steam_id: null,
        eos_id: null,
        team_id: null,
        squad_id: null,
        participants: [],
        teamkill: null,
        by: null,
        backfill: false,
        ...ctx,
      },
    },
    ...overrides,
  };
}

function renderList(overrides: Partial<Parameters<typeof EventList>[0]> = {}) {
  const props = {
    items: [event()],
    loading: false,
    failed: false,
    filtersApplied: false,
    defaultWindow: true,
    showServer: true,
    serverNames: new Map([[SERVER, 'Гарнизон | Альфа']]),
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
    expect(screen.getByRole('cell', { name: '4711' })).toBeInTheDocument();
  });

  it('keeps showing the rows while a refresh is running', () => {
    renderList({ loading: true });
    expect(screen.getByRole('table', { name: 'События' })).toBeInTheDocument();
  });

  it('draws nothing for an empty list after a failed request', () => {
    const { container } = renderList({ items: [], failed: true });
    expect(container).toBeEmptyDOMElement();
  });

  it('says the last 24 hours are empty and points to «Период» when nothing is filtered', () => {
    renderList({ items: [] });
    expect(screen.getByText('За последние 24 часа событий нет')).toBeInTheDocument();
    expect(screen.getByText(/Более ранние события — через «Период»/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сбросить фильтр' })).not.toBeInTheDocument();
  });

  it('offers a filter reset when the filters hide every event', () => {
    const { onResetFilters } = renderList({
      items: [],
      filtersApplied: true,
      defaultWindow: false,
    });
    expect(screen.getByText('Ничего не нашлось')).toBeInTheDocument();
    expect(
      screen.getByText('Ни одно событие не подходит под выбранные фильтры.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтр' }));
    expect(onResetFilters).toHaveBeenCalledTimes(1);
  });

  it('shows the type, the actor from payload.data and the short server name', () => {
    renderList();
    expect(screen.getByTitle('ID события 4711')).toHaveTextContent('Игрок подключился');
    expect(screen.getByText('Рэмбо')).toBeInTheDocument();
    expect(screen.getByTitle('Гарнизон | Альфа')).toHaveTextContent('Альфа');
  });

  it('falls back to the SteamID64 from ctx, and a dash when there is none', () => {
    renderList({
      items: [
        event({ id: 1 }, {}, { steam_id: '76561198000733103' }),
        event({ id: 2, event_type: 'NEW_GAME' }, { layer: 'Narva_RAAS_v1' }),
      ],
    });
    expect(screen.getByText('Steam 76561198000733103')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('hides the «Кто» column when no event in the list has an actor', () => {
    renderList({ items: [event({ event_type: 'TICK_RATE' }, { tick_rate: 49.9 })] });
    expect(screen.queryByRole('columnheader', { name: 'Кто' })).not.toBeInTheDocument();
  });

  it('hides the server column when the list is already scoped to one server', () => {
    renderList({ showServer: false });
    expect(screen.queryByRole('columnheader', { name: 'Сервер' })).not.toBeInTheDocument();
    expect(screen.queryByTitle('Гарнизон | Альфа')).not.toBeInTheDocument();
  });

  it('opens the record of the clicked event', () => {
    const item = event();
    const { onSelect } = renderList({ items: [item] });
    fireEvent.click(screen.getByTitle('Показать событие #4711'));
    expect(onSelect).toHaveBeenCalledWith(item);
  });

  it.each([
    ['SERVER_CRASH_LOOP', {}, 'text-crit-ink'],
    ['BRIDGE_GAP', {}, 'text-crit-ink'],
    // §2.D: вход, выход и матч — нейтральные бейджи со значком, цвет только у сбоев и наказаний.
    ['PLAYER_CONNECTED', {}, 'text-ink-2'],
    ['NEW_GAME', {}, 'text-ink-2'],
    ['PLAYER_BANNED', {}, 'text-warn-ink'],
    ['PLAYER_DIED', { teamkill: true }, 'text-warn-ink'],
    ['PLAYER_DIED', { teamkill: false }, 'text-ink-2'],
  ] as const)('tones the badge of %s %o with %s', (eventType, ctx, toneClass) => {
    renderList({ items: [event({ event_type: eventType }, {}, ctx)] });
    const badge = screen.getAllByRole('cell')[1]?.firstElementChild as HTMLElement;
    expect(badge).toHaveClass(toneClass);
  });
});
