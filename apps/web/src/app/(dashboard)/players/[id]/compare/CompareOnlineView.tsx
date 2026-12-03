'use client';

import { useEffect, useMemo, useState } from 'react';
import { type PickedPlayer, PlayerSearchSelect } from '@/components/PlayerSearchSelect';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CloseIcon,
  EmptyState,
  IconButton,
  InlineBanner,
  Skeleton,
} from '@/components/ui';
import { ApiError, apiResult } from '@/lib/api';
import { describeKnownError } from '@/lib/api-error-text';
import { type PlayerId, parsePlayerId } from '@/lib/ids';
import { describeLoadError } from '@/lib/load-error';
import { usePlayerNames } from '@/lib/use-player-names';
import { usePolledResource } from '@/lib/use-polled-resource';
import { fmtDuration, utcDayKey, weekStartMsForEndDay } from '../presence';
import {
  buildCompareWeekGrid,
  cellStyle,
  cellTitle,
  compareOnlinePath,
  nextWeekEndDay,
  overlapTotalSeconds,
  parseCompareOnlineResponse,
  prevWeekEndDay,
  summaryLabel,
} from './compare-online';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const WEEKDAY_LABELS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
// Сетка помещается в ширину и на телефоне: иначе часы после ~9:00 уезжали за горизонтальную
// прокрутку и неделя выглядела пустой при ненулевой сводке (ревью П6 W8).
const GRID_COLUMNS = '3.25rem repeat(24, minmax(0, 1fr))';

/** Цвета легенды повторяют заливку ячеек из {@link cellStyle}. */
const LEGEND = [
  { color: '#6c8fa3', label: 'Игрок A' },
  { color: '#c99a3e', label: 'Игрок B' },
  { color: '#5fa377', label: 'Совместно' },
];

const SELF_COMPARE_TEXT = 'Нельзя сравнивать игрока с самим собой.';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Russian text for the error codes of `GET /api/v1/players/compare-online`. */
const COMPARE_ERROR_TEXT: Record<string, string> = {
  invalid_args: 'Некорректный запрос сравнения.',
  date_range_too_long: 'Период сравнения слишком большой.',
  not_found: 'Игрок не найден.',
};

/** A failure whose message is already Russian and is shown to the operator as is. */
class CompareLoadError extends Error {}

function dayRowLabel(dayKey: string): string {
  const ms = Date.parse(`${dayKey}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return dayKey;
  const weekday = WEEKDAY_LABELS[new Date(ms).getUTCDay()] ?? '';
  return `${weekday} ${dayKey.slice(5)}`;
}

/** Shown instead of a name while `GET /players/{id}` has not answered. */
const PENDING_NAME = '…';

/**
 * Co-presence week grid of this player and a second one. The request path is the resource key,
 * so a change aborts the previous request; the body is validated and must be about the
 * selected second player before it is drawn.
 */
export function CompareOnlineView({
  playerId,
  initialOther,
}: {
  playerId: PlayerId;
  initialOther?: PlayerId;
}) {
  const [other, setOther] = useState<PickedPlayer | null>(
    initialOther && initialOther !== playerId
      ? { id: String(initialOther), canonical_name: PENDING_NAME }
      : null,
  );
  const [pickError, setPickError] = useState<string | null>(null);
  const [endDay, setEndDay] = useState<string>(() => utcDayKey(Date.now()));
  const otherId = other ? parsePlayerId(other.id) : null;
  const weekStartMs = weekStartMsForEndDay(endDay);
  const from = new Date(weekStartMs).toISOString();
  const to = new Date(weekStartMs + WEEK_MS).toISOString();
  const comparePath = otherId === null ? null : compareOnlinePath(playerId, otherId, from, to);
  const {
    data,
    loading,
    error: loadError,
    refresh,
  } = usePolledResource(comparePath, async (signal) => {
    if (!comparePath) throw new CompareLoadError('Второй игрок не выбран');
    const res = await apiResult<unknown>(comparePath, { signal });
    if (!res.ok) {
      if (res.error.status === 401 || res.error.status === 403) throw res.error;
      throw new CompareLoadError(describeKnownError(res.error, COMPARE_ERROR_TEXT));
    }
    const body = parseCompareOnlineResponse(res.data);
    if (!body) throw new CompareLoadError('Некорректный ответ сервера');
    if (body.players[1]?.player_id !== otherId) {
      throw new CompareLoadError('Ответ относится к другому игроку');
    }
    return body;
  });
  // A 401/403 hides the whole block, like the other player-card sections.
  const hidden = loadError instanceof ApiError;
  const error =
    loadError instanceof CompareLoadError
      ? loadError.message
      : loadError && describeLoadError(loadError);

  // The body carries ids only: nicknames come from the shared `GET /players/{id}` cache.
  const names = usePlayerNames(otherId === null ? [playerId] : [playerId, otherId]);
  // Until the lookup answers the name is a placeholder, never `#id`; `#id` only if the lookup failed.
  const nameOf = (id: PlayerId) =>
    names.has(id) ? (names.get(id) ?? `игрок #${id}`) : PENDING_NAME;
  useEffect(() => {
    if (otherId === null) return;
    if (!names.has(otherId)) return;
    const known = names.get(otherId) ?? `игрок #${otherId}`;
    setOther((prev) =>
      prev && prev.id === String(otherId) && prev.canonical_name !== known
        ? { id: prev.id, canonical_name: known }
        : prev,
    );
  }, [names, otherId]);

  const grid = useMemo(
    () => (data ? buildCompareWeekGrid(data, weekStartMs) : null),
    [data, weekStartMs],
  );

  if (hidden) return null;

  return (
    <Card padding="none" as="section">
      {/* Выбор второго игрока — в строке-шапке рядом с заголовком, а не отдельным полем в теле
          (§2.C, P3-5): «A и [ найти второго игрока ] · Игрок B: … ✕ · ‹ › неделя». */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <h2 className="min-w-0 truncate text-[13px] font-medium text-ink">
          {data && otherId !== null ? `${nameOf(playerId)} и ${nameOf(otherId)}` : 'Второй игрок'}
        </h2>
        <div className="w-full sm:w-64">
          <PlayerSearchSelect
            placeholder="Найти второго игрока…"
            onSelect={(player) => {
              if (player.id === String(playerId)) {
                setPickError(SELF_COMPARE_TEXT);
                return;
              }
              setPickError(null);
              setOther(player);
            }}
          />
        </div>
        {other ? (
          <div className="flex min-w-0 items-center gap-2 text-xs text-ink-2">
            <span className="whitespace-nowrap">Игрок B:</span>
            <span className="min-w-0 truncate" title={other.canonical_name}>
              <Badge>{other.canonical_name}</Badge>
            </span>
            <IconButton
              size="sm"
              icon={<CloseIcon />}
              label="Убрать второго игрока"
              onClick={() => setOther(null)}
            />
          </div>
        ) : null}
        {data && grid ? (
          <div className="flex items-center gap-2 sm:ml-auto">
            <Button size="sm" onClick={() => setEndDay((prev) => prevWeekEndDay(prev))}>
              Пред. неделя
            </Button>
            <Button size="sm" onClick={() => setEndDay((prev) => nextWeekEndDay(prev))}>
              След. неделя
            </Button>
          </div>
        ) : null}
        {pickError ? <p className="w-full text-xs text-crit">{pickError}</p> : null}
      </div>
      <CardBody className="space-y-4">
        {!other ? (
          <EmptyState
            title="Второй игрок не выбран"
            description="Выберите второго игрока, чтобы сравнить онлайн."
          />
        ) : error ? (
          <InlineBanner
            tone="crit"
            title="Не удалось сравнить онлайн"
            description={error}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        ) : loading || !data || !grid ? (
          <Skeleton variant="card" label="Загрузка сравнения онлайна" />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-4 text-2xs text-ink-2">
                {LEGEND.map((entry, index) => (
                  <span key={entry.label} className="flex items-center gap-1">
                    <span
                      aria-hidden="true"
                      className="inline-block h-2.5 w-2.5 rounded-sm"
                      style={{ backgroundColor: entry.color }}
                    />
                    {index < 2
                      ? `${entry.label} (${
                          data.players[index] ? nameOf(data.players[index].player_id) : '—'
                        })`
                      : entry.label}
                  </span>
                ))}
              </div>
              <span className="text-xs text-ink-3">
                Неделя (UTC): {grid.days[0]} — {grid.days.at(-1)}
              </span>
            </div>

            <div className="overflow-x-auto">
              <div className="text-2xs text-ink-3 sm:min-w-[720px]">
                <div className="grid gap-px" style={{ gridTemplateColumns: GRID_COLUMNS }}>
                  <div />
                  {HOURS.map((hour) => (
                    <div key={hour} className="text-center tabular-nums">
                      {hour % 3 === 0 ? hour : ''}
                    </div>
                  ))}
                </div>

                {grid.days.map((dayKey, dayIndex) => (
                  <div
                    key={dayKey}
                    className="mt-px grid gap-px"
                    style={{ gridTemplateColumns: GRID_COLUMNS }}
                  >
                    <div className="flex items-center whitespace-nowrap pr-1 text-ink-2">
                      {dayRowLabel(dayKey)}
                    </div>
                    {HOURS.map((hour) => {
                      const cell = grid.cells[dayIndex]?.[hour];
                      if (!cell) return <div key={hour} className="h-5" />;
                      const style = cellStyle(cell);
                      return (
                        <div
                          key={hour}
                          role="img"
                          title={cellTitle(cell, dayKey)}
                          aria-label={cellTitle(cell, dayKey)}
                          className={`h-5 rounded-sm ${style ? '' : 'bg-raised'}`}
                          style={style}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            <p className="rounded-ctl border border-line p-3 text-[13px] text-ink">
              {summaryLabel(overlapTotalSeconds(data.overlaps), data.overlaps.length)}
              <span className="ml-2 text-xs text-ink-3">
                (A: {fmtDuration((data.players[0]?.minutes ?? 0) * 60)} · B:{' '}
                {fmtDuration((data.players[1]?.minutes ?? 0) * 60)})
              </span>
            </p>
          </>
        )}
      </CardBody>
    </Card>
  );
}
