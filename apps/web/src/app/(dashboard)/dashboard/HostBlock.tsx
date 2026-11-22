'use client';
import { memo, useState } from 'react';
import { MetricHistoryModal, type MetricKey } from '@/components/MetricHistoryModal';
import {
  Card,
  CardBody,
  CardHeader,
  InlineBanner,
  Skeleton,
  StatusBadge,
  StatusDot,
  type StatusState,
} from '@/components/ui';
import { ChevronDownIcon, ChevronUpIcon } from '@/components/ui/icons';
import { formatBytes, formatBytesPerSec, formatPercent, formatUptime, ratio } from '@/lib/format';
import { type computeHostHealth, type HealthLevel, thresholdTone } from '@/lib/host-health';
import { useMediaQuery } from '@/lib/use-media-query';
import { HEALTH_LABEL } from './shared';
import type { BridgeStatus, DiskBreakdown, HostInfo, HostMetrics } from './types';

const HEALTH_STATE: Record<HealthLevel, StatusState> = {
  healthy: 'good',
  warning: 'warn',
  critical: 'crit',
  unknown: 'idle',
};

type MeterTone = 'neutral' | 'accent' | 'good' | 'warn' | 'crit';

/**
 * `thresholdTone` говорит на языке палитры (`emerald`/`amber`/`red`), строка метрики — на языке
 * состояний дизайн-системы; перевод здесь, чтобы не менять общую библиотеку ради одной страницы.
 */
const THRESHOLD_METER_TONE: Record<ReturnType<typeof thresholdTone>, MeterTone> = {
  emerald: 'good',
  amber: 'warn',
  red: 'crit',
};

const FILL_CLASS: Record<MeterTone, string> = {
  neutral: 'bg-ink-3',
  accent: 'bg-accent',
  good: 'bg-good',
  warn: 'bg-warn',
  crit: 'bg-crit',
};

const VALUE_TONE_CLASS: Record<MeterTone, string> = {
  neutral: 'text-ink',
  accent: 'text-accent',
  good: 'text-good',
  warn: 'text-warn',
  crit: 'text-crit',
};

export const HostBlock = memo(function HostBlock({
  bridge,
  info,
  infoError,
  metrics,
  metricsError,
  health,
  diskBreakdown,
  onDiskClick,
}: {
  bridge: BridgeStatus | null;
  info: HostInfo | null;
  infoError: string | null;
  metrics: HostMetrics | null;
  metricsError: string | null;
  health: ReturnType<typeof computeHostHealth>;
  diskBreakdown: DiskBreakdown | null;
  onDiskClick: () => void;
}) {
  const [openMetric, setOpenMetric] = useState<MetricKey | null>(null);
  const bridgeConnected = bridge?.connected === true;
  /*
   * `bridge === null` — статус ещё не пришёл, `connected: false` — пришёл и метрик не будет: иначе
   * карточка вечно крутила бы скелетоны.
   */
  const bridgeDown = bridge !== null && !bridgeConnected;
  const noMetrics = info === null || metrics === null;
  // На телефоне блок свёрнут до одной строки (решение 4a): сначала серверы, хост — по запросу.
  const phone = useMediaQuery('(max-width: 767px)', false);
  const [expanded, setExpanded] = useState(false);

  if (phone && !expanded) {
    return (
      <Card as="section" padding="none">
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setExpanded(true)}
          className="flex h-12 w-full items-center gap-2 px-4 text-left"
        >
          <StatusDot
            state={HEALTH_STATE[health.level]}
            label={HEALTH_LABEL[health.level]}
            hideLabel
          />
          <span className="text-[13px] font-medium text-ink">Хост</span>
          {metrics ? (
            <span className="min-w-0 truncate font-mono text-xs text-ink-3">
              CPU {Math.round(metrics.cpu_percent)}% · RAM{' '}
              {metrics.ram_total_bytes > 0
                ? `${Math.round((metrics.ram_used_bytes / metrics.ram_total_bytes) * 100)}%`
                : '—'}
            </span>
          ) : null}
          <ChevronDownIcon aria-hidden className="ml-auto size-4 shrink-0 text-ink-3" />
        </button>
      </Card>
    );
  }

  return (
    <Card as="section" padding="none" className="flex h-full flex-col">
      <CardHeader
        title="Хост"
        actions={
          <span className="flex items-center gap-2">
            <StatusBadge
              state={HEALTH_STATE[health.level]}
              label={HEALTH_LABEL[health.level]}
              size="sm"
            />
            {phone ? (
              <button
                type="button"
                aria-expanded
                aria-label="Свернуть блок «Хост»"
                onClick={() => setExpanded(false)}
                className="grid size-10 place-items-center rounded-ctl text-ink-3"
              >
                <ChevronUpIcon aria-hidden className="size-4" />
              </button>
            ) : null}
          </span>
        }
      />

      <Identity
        info={info}
        infoError={infoError}
        bridge={bridge}
        bridgeConnected={bridgeConnected}
        bridgeDown={bridgeDown}
      />

      <div className="min-h-0 flex-1 border-t border-line">
        {noMetrics ? (
          <CardBody>
            {bridgeDown ? (
              <InlineBanner
                tone="warn"
                title="Метрики хоста недоступны"
                description="Агент panel-host-bridge не отвечает, поэтому CPU, память, диск и сеть панели неоткуда взять. Запустите агент на хосте — плитки заполнятся сами."
              />
            ) : metricsError ? (
              // Без отдельного баннера 403 от отсутствующего host:metrics выглядел бы как вечная загрузка.
              <InlineBanner
                tone="crit"
                title={
                  metricsError.includes(' 403')
                    ? 'Нет прав на просмотр метрик хоста'
                    : 'Не удалось загрузить метрики хоста'
                }
                description={
                  metricsError.includes(' 403')
                    ? 'Обратитесь к администратору за правом host:metrics.'
                    : metricsError
                }
              />
            ) : (
              <Skeleton variant="row" count={4} label="Загружаем метрики хоста" />
            )}
          </CardBody>
        ) : (
          <div className="divide-y divide-line">
            <CpuMeter info={info} metrics={metrics} onOpen={() => setOpenMetric('cpu')} />
            <RamMeter metrics={metrics} onOpen={() => setOpenMetric('ram')} />
            {/* Идентификатор нужен сценарию e2e, который открывает детализацию диска. */}
            <div data-testid="disk-card">
              <DiskMeter metrics={metrics} diskBreakdown={diskBreakdown} onOpen={onDiskClick} />
            </div>
            <NetworkMeter metrics={metrics} onOpen={() => setOpenMetric('net')} />
          </div>
        )}
      </div>

      <Facts info={info} metrics={metrics} />
      {metrics ? (
        <MetricHistoryModal
          open={openMetric !== null}
          onClose={() => setOpenMetric(null)}
          metric={openMetric ?? 'cpu'}
          ramTotalBytes={metrics.ram_total_bytes}
          diskTotalBytes={metrics.disk_total_bytes}
        />
      ) : null}
    </Card>
  );
});

function Identity({
  info,
  infoError,
  bridge,
  bridgeConnected,
  bridgeDown,
}: {
  info: HostInfo | null;
  infoError: string | null;
  bridge: BridgeStatus | null;
  bridgeConnected: boolean;
  bridgeDown: boolean;
}) {
  const hostname = info?.hostname;
  const uptime = info ? formatUptime(info.uptime_seconds) : 'нет данных';
  const bridgeLabel = bridgeConnected
    ? `подключён${bridge?.version ? ` · v${bridge.version}` : ''}`
    : 'недоступен';

  return (
    <CardBody className="space-y-3">
      <div className="space-y-1">
        <p className="truncate text-[13px] font-medium text-ink">
          {hostname ?? (
            <span className="font-normal text-ink-3">
              {bridgeDown ? 'Хост не опознан' : 'Нет данных'}
            </span>
          )}
        </p>
        <p className="truncate text-xs text-ink-3">{hostCaption(info, bridgeDown, infoError)}</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label="Аптайм" value={uptime} />
        <div className="flex min-w-0 flex-col gap-1">
          <dt className="text-2xs uppercase tracking-[0.1em] text-ink-3">Bridge</dt>
          <dd>
            <StatusDot state={bridgeConnected ? 'good' : 'crit'} size="sm" label={bridgeLabel} />
          </dd>
        </div>
      </dl>
    </CardBody>
  );
}

function hostCaption(info: HostInfo | null, bridgeDown: boolean, infoError: string | null): string {
  if (info) return `${info.os_name} ${info.os_version} · ${info.arch}`;
  if (bridgeDown) return 'Имя, ОС и аптайм читает агент — он не отвечает.';
  if (infoError?.includes(' 403')) return 'Нет прав на просмотр сведений о хосте.';
  if (infoError) return `Не удалось загрузить сведения о хосте: ${infoError}`;
  return 'Загружаем сведения о хосте…';
}

function CpuMeter({
  info,
  metrics,
  onOpen,
}: {
  info: HostInfo;
  metrics: HostMetrics;
  onOpen: () => void;
}) {
  const pct = Math.max(0, Math.min(100, metrics.cpu_percent));
  const tone = THRESHOLD_METER_TONE[thresholdTone(pct / 100, 0.8, 0.95)];
  const cpuLabel = info.cpu_model && info.cpu_model !== 'unknown' ? info.cpu_model : null;
  const value = `${metrics.cpu_percent.toFixed(1)}%`;
  return (
    <Meter
      label="CPU"
      value={value}
      hint={cpuLabel ? `${cpuLabel} · ${info.cpu_cores} ядер` : `${info.cpu_cores} ядер`}
      tone={tone}
      progress={{ pct }}
      onOpen={onOpen}
      actionLabel={`CPU ${value} — открыть график за 24 часа`}
    />
  );
}

function RamMeter({ metrics, onOpen }: { metrics: HostMetrics; onOpen: () => void }) {
  const total = metrics.ram_total_bytes;
  if (total <= 0) {
    return (
      <Meter
        label="RAM"
        value="Нет данных"
        hint="Метрика не пришла"
        onOpen={onOpen}
        actionLabel="RAM: нет данных — открыть график за 24 часа"
      />
    );
  }
  const r = ratio(metrics.ram_used_bytes, total);
  const value = formatPercent(metrics.ram_used_bytes, total);
  return (
    <Meter
      label="RAM"
      value={value}
      hint={`${formatBytes(metrics.ram_used_bytes)} из ${formatBytes(total)}`}
      tone={THRESHOLD_METER_TONE[thresholdTone(r, 0.7, 0.85)]}
      progress={{ pct: r * 100 }}
      onOpen={onOpen}
      actionLabel={`RAM ${value} — открыть график за 24 часа`}
    />
  );
}

function DiskMeter({
  metrics,
  diskBreakdown,
  onOpen,
}: {
  metrics: HostMetrics;
  diskBreakdown: DiskBreakdown | null;
  onOpen: () => void;
}) {
  const total = metrics.disk_total_bytes;
  if (total <= 0) {
    return (
      <Meter
        label="Диск"
        value="Нет данных"
        hint="Метрика не пришла"
        onOpen={onOpen}
        actionLabel="Диск: нет данных — открыть детализацию"
      />
    );
  }
  const r = ratio(metrics.disk_used_bytes, total);
  const usedPct = r * 100;
  const tone = THRESHOLD_METER_TONE[thresholdTone(r, 0.75, 0.9)];
  const value = formatPercent(metrics.disk_used_bytes, total);
  const panelPct = diskBreakdown ? Math.min(diskBreakdown.panel_pct, usedPct) : 0;
  const otherPct = diskBreakdown ? Math.max(0, usedPct - panelPct) : 0;
  return (
    <Meter
      label="Диск"
      value={value}
      hint={`${formatBytes(metrics.disk_used_bytes)} из ${formatBytes(total)}`}
      tone={tone}
      progress={
        diskBreakdown
          ? {
              segments: [
                { pct: otherPct, tone: 'neutral', label: 'Прочее' },
                { pct: panelPct, tone: 'accent', label: 'Панель' },
              ],
            }
          : { pct: usedPct }
      }
      onOpen={onOpen}
      actionLabel={`Диск ${value} — открыть детализацию`}
    />
  );
}

function NetworkMeter({ metrics, onOpen }: { metrics: HostMetrics; onOpen: () => void }) {
  const rx = formatBytesPerSec(metrics.net_rx_bytes_per_sec);
  const tx = formatBytesPerSec(metrics.net_tx_bytes_per_sec);
  return (
    <Meter
      label="Сеть, приём"
      value={rx}
      hint={`Отдача ${tx}`}
      onOpen={onOpen}
      actionLabel={`Сеть: приём ${rx}, отдача ${tx} — открыть график за 24 часа`}
    />
  );
}

function Facts({ info, metrics }: { info: HostInfo | null; metrics: HostMetrics | null }) {
  const ip = info && info.ip_addresses.length > 0 ? info.ip_addresses.join(', ') : 'нет данных';
  const docker = info && info.docker_version !== '' ? info.docker_version : 'нет данных';
  const kernel = info?.kernel ?? 'нет данных';
  const load = metrics
    ? `${metrics.load_avg_1m.toFixed(2)} / ${metrics.load_avg_5m.toFixed(2)} / ${metrics.load_avg_15m.toFixed(2)}`
    : 'нет данных';

  return (
    <dl className="mt-auto grid grid-cols-2 gap-x-4 gap-y-3 border-t border-line px-4 py-3">
      <Fact label="Ядро" value={kernel} />
      <Fact label="Docker" value={docker} />
      <Fact label="IP" value={ip} />
      <Fact label="Нагрузка" value={load} />
    </dl>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  const isMissing = value === 'нет данных';
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-2xs uppercase tracking-[0.1em] text-ink-3">{label}</dt>
      <dd className={`truncate text-xs ${isMissing ? 'text-ink-3' : 'text-ink-2'}`} title={value}>
        {value}
      </dd>
    </div>
  );
}

type MeterSegment = {
  pct: number;
  tone: MeterTone;
  label: string;
};

type MeterProgress = { pct: number } | { segments: MeterSegment[] };

function isSegmented(progress: MeterProgress): progress is { segments: MeterSegment[] } {
  return 'segments' in progress;
}

function clampPct(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  return Math.min(100, Math.max(0, pct));
}

function Meter({
  label,
  value,
  hint,
  tone = 'neutral',
  progress,
  onOpen,
  actionLabel,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: MeterTone;
  progress?: MeterProgress;
  onOpen: () => void;
  actionLabel: string;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={actionLabel}
      className="w-full px-4 py-3 text-left transition-colors duration-150 hover:bg-raised/40"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-2xs uppercase tracking-[0.1em] text-ink-3">{label}</span>
        <span
          className={`font-mono text-[17px] font-medium tabular-nums tracking-tight ${VALUE_TONE_CLASS[tone]}`}
        >
          {value}
        </span>
      </div>
      {progress ? <MeterBar progress={progress} tone={tone} label={label} /> : null}
      {hint ? <p className="mt-1 truncate text-xs text-ink-3">{hint}</p> : null}
    </button>
  );
}

function MeterBar({
  progress,
  tone,
  label,
}: {
  progress: MeterProgress;
  tone: MeterTone;
  label: string;
}) {
  if (isSegmented(progress)) {
    return (
      <div className="mt-2">
        <div aria-hidden="true" className="flex h-1 overflow-hidden rounded-xs bg-raised">
          {progress.segments.map((segment) => (
            <span
              key={segment.label}
              className={FILL_CLASS[segment.tone]}
              style={{ width: `${clampPct(segment.pct)}%` }}
            />
          ))}
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-2xs text-ink-3">
          {progress.segments.map((segment) => (
            <li key={segment.label} className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${FILL_CLASS[segment.tone]}`}
              />
              <span>{segment.label}</span>
              <span className="font-mono tabular-nums text-ink-2">
                {clampPct(segment.pct).toFixed(1)}%
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const pct = clampPct(progress.pct);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className="mt-2 h-1 overflow-hidden rounded-xs bg-raised"
    >
      <div className={`h-full rounded-xs ${FILL_CLASS[tone]}`} style={{ width: `${pct}%` }} />
    </div>
  );
}
