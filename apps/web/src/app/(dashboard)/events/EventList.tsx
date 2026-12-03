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
import type { EventRecord } from '@/lib/data/dto';
import { formatDateTimeRu } from '@/lib/format';
import { useMediaQuery } from '@/lib/use-media-query';
import { eventActor, eventKey, kindLabel, shortServerName } from './helpers';

/**
 * Тон пилюли типа события: повторяет разбиение `kindTone` из `helpers.ts`, но выдаёт тон
 * дизайн-системы, а не классы; смысл несёт подпись `kindLabel`.
 */
const CRIT_TYPES = new Set(['SERVER_CRASH_LOOP', 'BRIDGE_GAP']);
const WARN_TYPES = new Set([
  'PLAYER_WARNED',
  'PLAYER_KICKED',
  'PLAYER_BANNED',
  'EAC_ACTION',
  'PARSER_UNMATCHED',
]);

function kindBadgeTone(event: Pick<EventRecord, 'event_type' | 'payload'>): BadgeTone {
  // §2.D: обычные события (вход, выход, матч) — нейтральные; цвет только у сбоев и наказаний.
  if (CRIT_TYPES.has(event.event_type)) return 'crit';
  if (WARN_TYPES.has(event.event_type) || event.payload.ctx.teamkill === true) return 'warn';
  return 'neutral';
}

/** Значок типа рядом с подписью: вход ↘ / выход ↗ / матч ▶ ■ (декоративный, смысл в подписи). */
function kindGlyph(kind: string): string | null {
  if (kind === 'PLAYER_CONNECTED') return '↘';
  if (kind === 'PLAYER_DISCONNECTED') return '↗';
  if (kind === 'NEW_GAME') return '▶';
  if (kind === 'ROUND_ENDED') return '■';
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
  defaultWindow,
  showServer,
  serverNames,
  showId = false,
  onSelect,
  onResetFilters,
}: {
  items: EventRecord[];
  loading: boolean;
  /** The list request failed: an empty list then means "unknown", not "no events". */
  failed: boolean;
  filtersApplied: boolean;
  /** Период не выбран: бэкенд отдаёт последние 24 часа — пустой список говорит именно о них. */
  defaultWindow: boolean;
  showServer: boolean;
  serverNames: ReadonlyMap<string, string>;
  /** Колонка «Идентификатор» (короткий ID события) из «Колонки ▾»; по умолчанию скрыта. */
  showId?: boolean;
  onSelect: (event: EventRecord) => void;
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
        title={
          filtersApplied
            ? 'Ничего не нашлось'
            : defaultWindow
              ? 'За последние 24 часа событий нет'
              : 'Событий пока нет'
        }
        description={
          filtersApplied
            ? defaultWindow
              ? 'За последние 24 часа ни одно событие не подходит под фильтры. Более ранние — через «Период».'
              : 'Ни одно событие не подходит под выбранные фильтры.'
            : 'Более ранние события — через «Период». Новые появятся здесь, как только серверы их пришлют.'
        }
        action={filtersApplied ? <Button onClick={onResetFilters}>Сбросить фильтр</Button> : null}
      />
    );
  }
  // §2.D: «Кто» скрывается, если во всей выборке пусто; идентификатор — в подсказке строки.
  const actors = new Map(items.map((event) => [eventKey(event), eventActor(event)]));
  const showActor = [...actors.values()].some(Boolean);
  const serverLabel = (event: EventRecord) =>
    serverNames.get(event.server_id) ?? event.server_id.slice(0, 8);
  if (phone) {
    // §2.D mobile: лента «15:33 · Игрок подключился · ник», сервер второй строкой.
    return (
      <ul aria-label="События" className="divide-y divide-line">
        {items.map((event) => (
          <li key={eventKey(event)} className="space-y-1 px-3 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <button
                type="button"
                className="font-mono text-xs text-ink-3 underline-offset-2 hover:text-ink hover:underline pointer-coarse:min-h-10"
                onClick={() => onSelect(event)}
                title={`Показать событие #${event.id}`}
              >
                <time
                  dateTime={event.event_at}
                  title={formatDateTimeRu(event.event_at, '—', { seconds: true })}
                >
                  {shortStamp(event.event_at)}
                </time>
              </button>
              <Badge size="sm" tone={kindBadgeTone(event)} title={`ID события ${event.id}`}>
                {kindGlyph(event.event_type) ? (
                  <span aria-hidden className="mr-1 text-ink-3">
                    {kindGlyph(event.event_type)}
                  </span>
                ) : null}
                {kindLabel(event.event_type)}
              </Badge>
              {actors.get(eventKey(event)) ? (
                <span className="min-w-0 truncate text-[13px] text-ink-2">
                  {actors.get(eventKey(event))}
                </span>
              ) : null}
            </div>
            {showServer ? <div className="text-xs text-ink-3">{serverLabel(event)}</div> : null}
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
          <TableRow key={eventKey(event)} interactive>
            <Td className="whitespace-nowrap">
              {/* Конверт открывается в модальном окне, поэтому здесь настоящая
                  кнопка, а не ссылка и не обработчик на строке. */}
              <button
                type="button"
                className="font-mono text-xs text-ink-3 underline-offset-2 transition-colors hover:text-ink hover:underline pointer-coarse:min-h-10"
                onClick={() => onSelect(event)}
                title={`Показать событие #${event.id}`}
              >
                <time
                  dateTime={event.event_at}
                  title={formatDateTimeRu(event.event_at, '—', { seconds: true })}
                >
                  {shortStamp(event.event_at)}
                </time>
              </button>
            </Td>
            <Td>
              <Badge size="sm" tone={kindBadgeTone(event)} title={`ID события ${event.id}`}>
                {kindGlyph(event.event_type) ? (
                  <span aria-hidden className="mr-1 text-ink-3">
                    {kindGlyph(event.event_type)}
                  </span>
                ) : null}
                {kindLabel(event.event_type)}
              </Badge>
            </Td>
            {showServer ? (
              // §2.E: короткое имя сервера, полное — в подсказке.
              <Td className="text-ink-2">
                <span title={serverLabel(event)}>{shortServerName(serverLabel(event))}</span>
              </Td>
            ) : null}
            {showActor ? (
              <Td truncate className="text-ink-2">
                {actors.get(eventKey(event)) ?? '—'}
              </Td>
            ) : null}
            {showId ? <Td className="font-mono text-xs text-ink-3">{event.id}</Td> : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
