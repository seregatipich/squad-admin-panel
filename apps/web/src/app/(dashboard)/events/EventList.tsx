'use client';
import {
  Badge,
  type BadgeTone,
  Button,
  EmptyState,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';
import { useMediaQuery } from '@/lib/use-media-query';
import { type EventListItem, kindLabel, shortServerName } from './helpers';

/**
 * Тон пилюли типа события: повторяет разбиение `kindTone` из `helpers.ts`, но выдаёт тон
 * дизайн-системы, а не классы; смысл несёт подпись `kindLabel`.
 */
function kindBadgeTone(kind: string): BadgeTone {
  // §2.D: обычные события (вход, выход, матч) — нейтральные; цвет только у сбоев.
  if (kind.startsWith('server.crashed') || kind.endsWith('.failed')) return 'crit';
  if (kind.startsWith('banname.matched')) return 'warn';
  return 'neutral';
}

/** Значок типа рядом с подписью: вход ↘ / выход ↗ / матч ▶ ■ (декоративный, смысл в подписи). */
function kindGlyph(kind: string): string | null {
  if (kind.startsWith('player.connected')) return '↘';
  if (kind.startsWith('player.disconnected')) return '↗';
  if (kind.startsWith('match.started')) return '▶';
  if (kind.startsWith('match.ended')) return '■';
  return null;
}

/**
 * Время события в ленте коротко — «22.11 15:44» (§1.2, ревью П5 W17); полное значение с секундами —
 * в подсказке.
 */
function shortStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date
    .toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    .replace(',', '');
}

/** Table of the loaded events with its loading and empty states. */
export function EventList({
  items,
  loading,
  failed,
  filtersApplied,
  showServer,
  showId = false,
  onSelect,
  onResetFilters,
}: {
  items: EventListItem[];
  loading: boolean;
  /** The list request failed: an empty list then means "unknown", not "no events". */
  failed: boolean;
  filtersApplied: boolean;
  showServer: boolean;
  /** Колонка «Идентификатор» (короткий ID события) из «Колонки ▾»; по умолчанию скрыта. */
  showId?: boolean;
  onSelect: (event: EventListItem) => void;
  onResetFilters: () => void;
}) {
  const phone = useMediaQuery('(max-width: 767px)', false);
  if (loading && items.length === 0) {
    return (
      <div className="p-3">
        <SkeletonTable rows={8} cols={showServer ? 5 : 4} label="Загружаем журнал событий" />
      </div>
    );
  }
  if (!loading && items.length === 0 && failed) return null;
  if (!loading && items.length === 0) {
    return (
      <EmptyState
        variant={filtersApplied ? 'filtered' : 'initial'}
        title={filtersApplied ? 'Ничего не нашлось' : 'Событий пока нет'}
        description={
          filtersApplied
            ? 'Ни одно событие не подходит под выбранные фильтры.'
            : 'Как только серверы начнут присылать события, они появятся здесь.'
        }
        action={filtersApplied ? <Button onClick={onResetFilters}>Сбросить фильтр</Button> : null}
      />
    );
  }
  // §2.D: «Кто» скрывается, если во всей выборке пусто; идентификатор — в подсказке строки.
  const showActor = items.some((event) => event.actor_nickname);
  if (phone) {
    // §2.D mobile: лента «15:33 · Игрок подключился · ник», сервер второй строкой.
    return (
      <ul aria-label="События" className="divide-y divide-line">
        {items.map((event) => (
          <li key={event.event_id} className="space-y-1 px-3 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <button
                type="button"
                className="font-mono text-xs text-ink-3 underline-offset-2 hover:text-ink hover:underline pointer-coarse:min-h-10"
                onClick={() => onSelect(event)}
                title={`Показать конверт события ${event.event_id.slice(0, 8)}`}
              >
                <time
                  dateTime={event.occurred_at}
                  title={formatDateTimeRu(event.occurred_at, '—', { seconds: true })}
                >
                  {shortStamp(event.occurred_at)}
                </time>
              </button>
              <Badge
                size="sm"
                tone={kindBadgeTone(event.kind)}
                title={`ID события ${event.event_id}`}
              >
                {kindGlyph(event.kind) ? (
                  <span aria-hidden className="mr-1 text-ink-3">
                    {kindGlyph(event.kind)}
                  </span>
                ) : null}
                {kindLabel(event.kind)}
              </Badge>
              {event.actor_nickname ? (
                <span className="min-w-0 truncate text-[13px] text-ink-2">
                  {event.actor_nickname}
                </span>
              ) : null}
            </div>
            {showServer ? (
              <div className="text-xs text-ink-3">
                {event.server_name ?? shortServerName(event)}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <Table dense ariaLabel="События">
      <TableHead>
        <TableRow>
          <Th>Время</Th>
          <Th>Тип</Th>
          {showServer ? <Th>Сервер</Th> : null}
          {showActor ? <Th>Кто</Th> : null}
          {showId ? <Th>Идентификатор</Th> : null}
        </TableRow>
      </TableHead>
      <TableBody>
        {items.map((event) => (
          <TableRow key={event.event_id} interactive>
            <Td className="whitespace-nowrap">
              {/* Конверт открывается в модальном окне, поэтому здесь настоящая
                  кнопка, а не ссылка и не обработчик на строке. */}
              <button
                type="button"
                className="font-mono text-xs text-ink-3 underline-offset-2 transition-colors hover:text-ink hover:underline pointer-coarse:min-h-10"
                onClick={() => onSelect(event)}
                title={`Показать конверт события ${event.event_id.slice(0, 8)}`}
              >
                <time
                  dateTime={event.occurred_at}
                  title={formatDateTimeRu(event.occurred_at, '—', { seconds: true })}
                >
                  {shortStamp(event.occurred_at)}
                </time>
              </button>
            </Td>
            <Td>
              <Badge
                size="sm"
                tone={kindBadgeTone(event.kind)}
                title={`ID события ${event.event_id}`}
              >
                {kindGlyph(event.kind) ? (
                  <span aria-hidden className="mr-1 text-ink-3">
                    {kindGlyph(event.kind)}
                  </span>
                ) : null}
                {kindLabel(event.kind)}
              </Badge>
            </Td>
            {showServer ? (
              // §2.E: имя сервера, а не слаг; слаг — в подсказке.
              <Td className="text-ink-2">
                <span title={event.server_slug ?? undefined}>
                  {event.server_name ?? shortServerName(event)}
                </span>
              </Td>
            ) : null}
            {showActor ? (
              <Td truncate className="text-ink-2">
                {event.actor_nickname ?? '—'}
              </Td>
            ) : null}
            {showId ? (
              <Td className="font-mono text-xs text-ink-3">
                <span title={event.event_id}>{event.event_id.slice(0, 8)}</span>
              </Td>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
