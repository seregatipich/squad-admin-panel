'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CloseIcon,
  EmptyState,
  IconButton,
  InlineBanner,
  Skeleton,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { type PickedPlayer, PlayerSearchSelect } from '../../../issues/PlayerSearchSelect';
import { fmtDuration, utcDayKey, weekStartMsForEndDay } from '../presence';
import { SteamFriendCheck } from '../SteamFriendCheck';
import {
  buildCompareWeekGrid,
  type CompareOnlineResponse,
  cellStyle,
  cellTitle,
  nextWeekEndDay,
  parseCompareOnlineResponse,
  prevWeekEndDay,
  summaryLabel,
} from './compare-online';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const WEEKDAY_LABELS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const GRID_COLUMNS = '56px repeat(24, minmax(14px, 1fr))';

/** Цвета легенды повторяют заливку ячеек из {@link cellStyle}. */
const LEGEND = [
  { color: '#6c8fa3', label: 'Игрок A' },
  { color: '#c99a3e', label: 'Игрок B' },
  { color: '#5fa377', label: 'Совместно' },
];

const SELF_COMPARE_TEXT = 'Нельзя сравнивать игрока с самим собой.';

/** Russian text for the error codes of `GET /api/v1/players/:id/compare-online`. */
const COMPARE_ERROR_TEXT: Record<string, string> = {
  same_player: SELF_COMPARE_TEXT,
  invalid_window: 'Некорректный период сравнения.',
  window_too_large: 'Период сравнения слишком большой.',
  player_not_found: 'Игрок не найден.',
};

/** A failure whose message is already Russian and is shown to the operator as is. */
class CompareLoadError extends Error {}

function dayRowLabel(dayKey: string): string {
  const ms = Date.parse(`${dayKey}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return dayKey;
  const weekday = WEEKDAY_LABELS[new Date(ms).getUTCDay()] ?? '';
  return `${weekday} ${dayKey.slice(5)}`;
}

/**
 * Co-presence week grid of this player and a second one picked on the page.
 *
 * Every request goes through the effect, so the effect's cleanup aborts the
 * previous one whenever the pair, the week or the retry counter changes —
 * «Повторить» bumps that counter instead of calling the loader directly, so a
 * late answer can never overwrite the current selection (#471). The body is
 * validated and must be about the selected second player before it is drawn.
 */
export function CompareOnlineView({
  playerId,
  initialOther,
}: {
  playerId: string;
  initialOther?: string;
}) {
  const [other, setOther] = useState<PickedPlayer | null>(
    initialOther && initialOther !== playerId
      ? { id: initialOther, canonical_name: initialOther }
      : null,
  );
  const [pickError, setPickError] = useState<string | null>(null);
  const [endDay, setEndDay] = useState<string>(() => utcDayKey(Date.now()));
  const [data, setData] = useState<CompareOnlineResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const otherId = other?.id ?? null;

  const load = useCallback(() => {
    if (!otherId) {
      setData(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setHidden(false);
    setError(null);
    const from = utcDayKey(weekStartMsForEndDay(endDay));
    const params = new URLSearchParams({ other: otherId, from, to: endDay });
    apiResult<unknown>(
      `/api/v1/players/${encodeURIComponent(playerId)}/compare-online?${params.toString()}`,
      { signal: controller.signal },
    )
      .then((res) => {
        if (!res.ok) {
          if (res.error.status === 401 || res.error.status === 403) {
            setHidden(true);
            return null;
          }
          const code = res.error.jsonBody<{ error?: string }>()?.error;
          throw new CompareLoadError(
            (code && COMPARE_ERROR_TEXT[code]) || describeHttpStatus(res.error.status),
          );
        }
        const body = parseCompareOnlineResponse(res.data);
        if (!body) throw new CompareLoadError('Некорректный ответ сервера');
        if (body.players[1].id !== otherId) {
          throw new CompareLoadError('Ответ относится к другому игроку');
        }
        return body;
      })
      .then((body) => {
        if (!cancelled && body) setData(body);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof CompareLoadError ? err.message : describeLoadError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [playerId, otherId, endDay]);

  // `retryCount` is not read by the loader: bumping it only re-runs the effect,
  // so a retry is aborted by the same cleanup as any other request.
  // biome-ignore lint/correctness/useExhaustiveDependencies: retryCount is a re-run trigger
  useEffect(() => load(), [load, retryCount]);

  // Sync the picker label with the real canonical name once it's known — a
  // deep-linked `initialOther` id has no name until the first response.
  useEffect(() => {
    if (!data) return;
    const [, playerB] = data.players;
    setOther((prev) =>
      prev && prev.id === playerB.id && prev.canonical_name !== playerB.canonical_name
        ? { id: playerB.id, canonical_name: playerB.canonical_name }
        : prev,
    );
  }, [data]);

  const grid = useMemo(() => {
    if (!data) return null;
    return buildCompareWeekGrid(
      data.sessions.a,
      data.sessions.b,
      weekStartMsForEndDay(data.window.to),
      Date.now(),
    );
  }, [data]);

  if (hidden) return null;

  return (
    <Card padding="none" as="section">
      <CardHeader
        title="Второй игрок"
        actions={
          data && grid ? (
            <>
              <Button size="sm" onClick={() => setEndDay((prev) => prevWeekEndDay(prev))}>
                Пред. неделя
              </Button>
              <Button size="sm" onClick={() => setEndDay((prev) => nextWeekEndDay(prev))}>
                След. неделя
              </Button>
            </>
          ) : undefined
        }
      />
      <CardBody className="space-y-4">
        <div className="max-w-sm">
          <PlayerSearchSelect
            placeholder="Найти второго игрока…"
            onSelect={(player) => {
              if (player.id === playerId) {
                setPickError(SELF_COMPARE_TEXT);
                return;
              }
              setPickError(null);
              setOther(player);
            }}
          />
          {pickError ? <p className="mt-2 text-xs text-crit">{pickError}</p> : null}
          {other ? (
            <div className="mt-2 flex items-center gap-2 text-xs text-ink-2">
              Игрок B:
              <Badge>{other.canonical_name}</Badge>
              <SteamFriendCheck key={other.id} playerId={playerId} otherPlayerId={other.id} />
              <IconButton
                size="sm"
                icon={<CloseIcon />}
                label="Убрать второго игрока"
                onClick={() => setOther(null)}
              />
            </div>
          ) : null}
        </div>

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
              <Button size="sm" onClick={() => setRetryCount((count) => count + 1)}>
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
                      ? `${entry.label} (${data.players[index]?.canonical_name ?? '—'})`
                      : entry.label}
                  </span>
                ))}
              </div>
              <span className="text-xs text-ink-3">
                Неделя (UTC): {data.window.from} — {data.window.to}
              </span>
            </div>

            <div className="overflow-x-auto">
              <div className="min-w-[720px] text-2xs text-ink-3">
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
              {summaryLabel(data.overlap.total_seconds, data.overlap.concurrent_count)}
              <span className="ml-2 text-xs text-ink-3">
                ({fmtDuration(data.overlap.total_seconds)})
              </span>
            </p>
          </>
        )}
      </CardBody>
    </Card>
  );
}
