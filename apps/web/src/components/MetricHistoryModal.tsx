'use client';

import { unpackHostMetrics } from '@squad/shared-config/metrics-pack';
import dynamic from 'next/dynamic';
import { useMemo } from 'react';
import { Button, EmptyState, InlineBanner, Modal, Skeleton } from '@/components/ui';
import { describeHttpError } from '@/lib/api';
import { useApiResource } from '@/lib/use-polled-resource';
import type { MetricKey, MetricPoint } from './MetricHistoryChart';

const Chart = dynamic(() => import('./MetricHistoryChart'), {
  ssr: false,
  loading: () => <Skeleton variant="card" label="Загрузка графика" />,
});

const METRIC_TITLES: Record<MetricKey, string> = {
  cpu: 'CPU',
  ram: 'RAM',
  disk: 'Диск',
  net: 'Сеть',
};

interface HistoryResponse {
  ts: number[];
  v: number[][];
}

export type { MetricKey };

/**
 * История метрики хоста за сутки.
 *
 * Окно — {@link Modal} на нативном `<dialog>`; состояния экрана отвечают на
 * все четыре вопроса §8: заглушка на время запроса, `EmptyState` при пустой
 * истории и `InlineBanner` с «Повторить» при отказе. Повтор перезапускает тот
 * же запрос, а не перемонтирует окно.
 */
export function MetricHistoryModal(props: {
  open: boolean;
  onClose: () => void;
  metric: MetricKey;
  ramTotalBytes: number;
  diskTotalBytes: number;
}) {
  const { open, onClose, metric, ramTotalBytes, diskTotalBytes } = props;
  const history = useApiResource<HistoryResponse>(
    open ? '/api/v1/host/metrics/history?seconds=86400' : null,
  );
  const data = useMemo<MetricPoint[] | null>(
    () =>
      history.data?.ts.map((t, i) => {
        const m = unpackHostMetrics(history.data?.v[i] ?? []);
        return {
          ts: t,
          cpu: m.cpu_percent,
          ram_pct: ramTotalBytes > 0 ? (m.ram_used_bytes / ramTotalBytes) * 100 : 0,
          disk_pct: diskTotalBytes > 0 ? (m.disk_used_bytes / diskTotalBytes) * 100 : 0,
          rx: m.net_rx_bytes_per_sec,
          tx: m.net_tx_bytes_per_sec,
        };
      }) ?? null,
    [history.data, ramTotalBytes, diskTotalBytes],
  );

  if (!open) return null;

  return (
    <Modal
      open
      onClose={onClose}
      title={`${METRIC_TITLES[metric]} · 24 часа`}
      size="lg"
      closeLabel="Закрыть"
    >
      {history.error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить историю"
          description={describeHttpError(history.error)}
          action={
            <Button variant="secondary" onClick={() => void history.refresh()}>
              Повторить
            </Button>
          }
        />
      ) : data === null ? (
        <Skeleton variant="card" label="Загрузка истории метрики" />
      ) : data.length === 0 ? (
        <EmptyState
          title="Нет данных за 24 часа"
          description="Агент не присылал измерений за последние сутки."
        />
      ) : (
        <Chart metric={metric} data={data} />
      )}
    </Modal>
  );
}
