'use client';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { SegmentedControl, Select, Toolbar } from '@/components/ui';
import {
  ANALYTICS_RANGE_ROLLING,
  ANALYTICS_WINDOW_PRESETS,
  type AnalyticsRangeMode,
  analyticsWindowRange,
  buildAnalyticsWindowQuery,
} from '@/lib/analytics-window';
import { ApiError, apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

export interface AnalyticsServerOption {
  id: string;
  display_name: string;
}

/**
 * Aggregations over a multi-day window are heavier than usual reads, so they get the generous
 * bound `useApiResource` uses instead of the 10 s default.
 */
const ANALYTICS_TIMEOUT_MS = 30_000;

/** Hours of the day marked on the 24-bar hourly charts. */
export const AXIS_HOURS = [0, 6, 12, 18];

export interface AnalyticsWindowOptions {
  /** Initially selected window length in days. */
  defaultDays: number;
  /** Initially selected server; empty means every server. */
  initialServerId?: string;
  /** Popular-maps/layers cap sent with every request. */
  limit?: number;
  /**
   * `rolling` (the default) uses `windowDays` ending now. `fixed` sends the
   * given bounds. `invalid` does not request anything.
   */
  rangeMode?: AnalyticsRangeMode;
}

export interface AnalyticsWindow<T> {
  serverId: string;
  setServerId: (serverId: string) => void;
  windowDays: number;
  setWindowDays: (days: number) => void;
  data: T | null;
  loading: boolean;
  error: string | null;
  /** Window of the last successful load; null until the first one. */
  range: { from: string; to: string } | null;
  /**
   * CSV link for exactly the data on screen (server and window of the last successful load, not
   * the controls' current values); null until the first load succeeds.
   */
  csvHref: string | null;
  load: () => Promise<void>;
  exportJson: (fileName: string) => void;
}

/**
 * Loads an analytics endpoint for a server and a window.
 *
 * `analyticsWindowRange()` reads the clock, so a rolling window is recomputed on every `load()`
 * (mount, server/period change, "Повторить"): otherwise a retry would replay a stale `to`.
 * `range` is committed only after a successful load, past the first client render, so server HTML
 * and the initial client render agree.
 *
 * A request counter drops the response of any request that is no longer the newest; `loading`
 * clears only when the newest request settles. An `invalid` range cancels the in-flight request
 * and clears the previous payload instead of showing a window the operator did not ask for.
 *
 * @param endpoint API path without a query string, e.g. `/api/v1/analytics/dashboard`.
 */
export function useAnalyticsWindow<T>(
  endpoint: string,
  options: AnalyticsWindowOptions,
): AnalyticsWindow<T> {
  const { defaultDays, limit, rangeMode = ANALYTICS_RANGE_ROLLING } = options;
  const initialServerId = options.initialServerId ?? '';
  const [serverId, setServerId] = useState<string>(initialServerId);
  const [windowDays, setWindowDays] = useState<number>(defaultDays);
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<{
    serverId: string;
    from: string;
    to: string;
  } | null>(null);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    if (rangeMode.kind === 'invalid') {
      requestRef.current += 1;
      setData(null);
      setApplied(null);
      setError(null);
      setLoading(false);
      return;
    }
    const freshRange =
      rangeMode.kind === 'fixed'
        ? { from: rangeMode.from, to: rangeMode.to }
        : analyticsWindowRange(windowDays);
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const query = buildAnalyticsWindowQuery({
        serverId: serverId || null,
        from: freshRange.from,
        to: freshRange.to,
        limit,
      });
      const body = await apiFetch<T>(`${endpoint}${query}`, { timeoutMs: ANALYTICS_TIMEOUT_MS });
      if (requestRef.current !== requestId) return;
      setData(body);
      setApplied({ serverId, ...freshRange });
    } catch (e) {
      if (requestRef.current !== requestId) return;
      setError(
        e instanceof ApiError && e.status === 403
          ? 'Недостаточно прав для просмотра аналитики.'
          : describeLoadError(e),
      );
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [endpoint, serverId, windowDays, limit, rangeMode]);

  useEffect(() => {
    void load();
  }, [load]);

  const range = applied ? { from: applied.from, to: applied.to } : null;
  const csvHref = applied
    ? `${endpoint}${buildAnalyticsWindowQuery({
        serverId: applied.serverId || null,
        from: applied.from,
        to: applied.to,
        format: 'csv',
        limit,
      })}`
    : null;

  const exportJson = useCallback(
    (fileName: string) => {
      if (!data) return;
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      // The download can start asynchronously in some browsers; revoking in the same tick as click() risks an empty download.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    },
    [data],
  );

  return {
    serverId,
    setServerId,
    windowDays,
    setWindowDays,
    data,
    loading,
    error,
    range,
    csvHref,
    load,
    exportJson,
  };
}

/** Server select and the 7/30/90 day switch shared by the dashboard overview. */
export function AnalyticsToolbar<T>({
  servers,
  window: state,
}: {
  servers: AnalyticsServerOption[];
  window: AnalyticsWindow<T>;
}) {
  const serverSelectId = useId();
  return (
    <Toolbar
      filters={
        <>
          <label className="sr-only" htmlFor={serverSelectId}>
            Сервер
          </label>
          <div className="w-56">
            <Select
              id={serverSelectId}
              size="sm"
              value={state.serverId}
              onChange={(e) => state.setServerId(e.target.value)}
            >
              <option value="">Все серверы</option>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.display_name}
                </option>
              ))}
            </Select>
          </div>
          <SegmentedControl
            ariaLabel="Период"
            size="sm"
            value={String(state.windowDays)}
            onChange={(value) => state.setWindowDays(Number(value))}
            items={ANALYTICS_WINDOW_PRESETS.map((preset) => ({
              value: String(preset.days),
              label: preset.label,
            }))}
          />
        </>
      }
      summary={state.loading ? 'Обновляем…' : undefined}
    />
  );
}
