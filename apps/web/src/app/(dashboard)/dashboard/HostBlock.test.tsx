// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostBlock } from './HostBlock';
import type { BridgeStatus, DiskBreakdown, HostInfo, HostMetrics } from './types';

vi.mock('@/components/MetricHistoryModal', () => ({
  MetricHistoryModal: () => null,
}));

const media = vi.hoisted(() => ({ phone: false }));
vi.mock('@/lib/use-media-query', () => ({
  useMediaQuery: () => media.phone,
}));

const INFO: HostInfo = {
  hostname: 'local-mock',
  os_name: 'Ubuntu',
  os_version: '24.04.3 LTS',
  kernel: '6.8.0-71-generic',
  arch: 'x64',
  cpu_model: 'AMD Ryzen 7 5800X 8-Core',
  cpu_cores: 8,
  ram_total_bytes: 32 * 1024 ** 3,
  uptime_seconds: 14 * 86_400,
  docker_version: '27.3.1',
  ip_addresses: ['192.168.1.10'],
};

const METRICS: HostMetrics = {
  cpu_percent: 26.9,
  ram_used_bytes: 12 * 1024 ** 3,
  ram_total_bytes: 32 * 1024 ** 3,
  disk_used_bytes: 48 * 1024 ** 3,
  disk_total_bytes: 390 * 1024 ** 3,
  net_rx_bytes_per_sec: 1200,
  net_tx_bytes_per_sec: 400,
  load_avg_1m: 0.42,
  load_avg_5m: 0.51,
  load_avg_15m: 0.48,
  sampled_at: '2026-10-31T00:00:00.000Z',
};

const BRIDGE: BridgeStatus = {
  connected: true,
  version: '0.0.0-local-mock',
  round_trip_ms: 3,
};

const DISK: DiskBreakdown = {
  configs_bytes: 0,
  saved_total_bytes: 0,
  saved_per_server: [],
  depot_volume_bytes: 0,
  docker_volumes: [],
  docker_images: [],
  audit_archive_bytes: 0,
  total_panel_bytes: 0,
  host_total_bytes: METRICS.disk_total_bytes,
  host_used_bytes: METRICS.disk_used_bytes,
  computed_at: METRICS.sampled_at,
  cache_age_seconds: 0,
  panel_pct: 4,
  other_pct: 8,
};

function renderHost(
  overrides: Partial<{
    bridge: BridgeStatus | null;
    info: HostInfo | null;
    infoError: string | null;
    metrics: HostMetrics | null;
    metricsError: string | null;
    diskBreakdown: DiskBreakdown | null;
    onDiskClick: () => void;
  }> = {},
) {
  const onDiskClick = overrides.onDiskClick ?? vi.fn();
  render(
    <HostBlock
      bridge={overrides.bridge === undefined ? BRIDGE : overrides.bridge}
      info={overrides.info === undefined ? INFO : overrides.info}
      infoError={overrides.infoError ?? null}
      metrics={overrides.metrics === undefined ? METRICS : overrides.metrics}
      metricsError={overrides.metricsError ?? null}
      health={{ level: 'healthy', reasons: [] }}
      diskBreakdown={overrides.diskBreakdown === undefined ? DISK : overrides.diskBreakdown}
      onDiskClick={onDiskClick}
    />,
  );
  return { onDiskClick };
}

afterEach(() => {
  cleanup();
  media.phone = false;
});

describe('HostBlock', () => {
  it('is a read-only health panel: no docker prune or bridge restart actions', () => {
    renderHost();

    const card = screen.getByRole('heading', { name: 'Хост' }).closest('section');
    if (!card) throw new Error('карточка хоста не найдена');
    expect(within(card).queryByRole('button', { name: 'Очистить docker' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Перезапустить агент' })).toBeNull();
    expect(screen.queryByText('Очистить docker')).not.toBeInTheDocument();
    expect(screen.queryByText('Перезапустить агент')).not.toBeInTheDocument();
  });

  it('leads with hostname, OS and glanceable facts instead of action buttons', () => {
    renderHost();

    expect(screen.getByText('local-mock')).toBeInTheDocument();
    expect(screen.getByText('Ubuntu 24.04.3 LTS · x64')).toBeInTheDocument();
    expect(screen.getByText('14d')).toBeInTheDocument();
    expect(screen.getByText(/подключён · v0\.0\.0-local-mock/)).toBeInTheDocument();
    expect(screen.getByText('6.8.0-71-generic')).toBeInTheDocument();
    expect(screen.getByText('27.3.1')).toBeInTheDocument();
    expect(screen.getByText('192.168.1.10')).toBeInTheDocument();
    expect(screen.getByText('0.42 / 0.51 / 0.48')).toBeInTheDocument();
  });

  it('shows CPU, RAM, disk and network as compact meters', () => {
    renderHost();

    expect(screen.getByText('26.9%')).toBeInTheDocument();
    expect(screen.getByText(/AMD Ryzen 7 5800X 8-Core · 8 ядер/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'CPU' })).toHaveAttribute(
      'aria-valuenow',
      '26.9',
    );
    expect(screen.getByRole('progressbar', { name: 'RAM' })).toBeInTheDocument();
    expect(screen.getByText('Прочее')).toBeInTheDocument();
    expect(screen.getByText('Панель')).toBeInTheDocument();
    expect(screen.getByText('Отдача 400 B/s')).toBeInTheDocument();
  });

  it('opens disk detail from the meter row, not from a maintenance button', () => {
    const { onDiskClick } = renderHost();

    fireEvent.click(screen.getByRole('button', { name: /Диск .*открыть детализацию/ }));
    expect(onDiskClick).toHaveBeenCalledTimes(1);
  });

  it('tells a downed bridge apart from metrics that are still loading', () => {
    renderHost({
      bridge: { connected: false },
      info: null,
      metrics: null,
    });

    expect(screen.getByText('Метрики хоста недоступны')).toBeInTheDocument();
    expect(screen.queryByText('Загружаем метрики хоста')).not.toBeInTheDocument();
    expect(screen.getByText('Имя, ОС и аптайм читает агент — он не отвечает.')).toBeInTheDocument();
    expect(screen.getByText('недоступен')).toBeInTheDocument();
    expect(screen.queryByText('Очистить docker')).not.toBeInTheDocument();
    expect(screen.queryByText('Перезапустить агент')).not.toBeInTheDocument();
  });

  it('keeps the loading skeletons while the bridge is up but metrics have not arrived', () => {
    renderHost({ info: null, metrics: null });

    expect(screen.getByText('Загружаем метрики хоста')).toBeInTheDocument();
    expect(screen.getByText('Загружаем сведения о хосте…')).toBeInTheDocument();
  });

  it('names the missing permission instead of spinning forever on a 403', () => {
    renderHost({
      info: null,
      metrics: null,
      infoError: 'GET /api/v1/host/info 403',
      metricsError: 'GET /api/v1/host/metrics 403',
    });

    expect(screen.getByText('Нет прав на просмотр метрик хоста')).toBeInTheDocument();
    expect(screen.getByText('Нет прав на просмотр сведений о хосте.')).toBeInTheDocument();
  });

  it('collapses to a one-line CPU/RAM summary on a phone and expands on tap', () => {
    media.phone = true;
    renderHost();

    const summary = screen.getByRole('button', { expanded: false });
    expect(summary).toHaveTextContent(/Хост.*CPU \d+% · RAM \d+%/);
    expect(screen.queryByTestId('disk-card')).toBeNull();

    fireEvent.click(summary);
    expect(screen.getByTestId('disk-card')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть блок «Хост»' }));
    expect(screen.queryByTestId('disk-card')).toBeNull();
  });
});
