'use client';
import { HEARTBEAT_INTERVAL_MS, HEARTBEAT_TTL_SECONDS } from '@squad/shared-config/heartbeat';
import { memo, type ReactNode, useState } from 'react';
import {
  Card,
  CardBody,
  CardHeader,
  Code,
  formatAbsolute,
  InlineBanner,
  Modal,
  StatusBadge,
  StatusDot,
  type StatusState,
} from '@/components/ui';
import { ChevronRightIcon } from '@/components/ui/icons';
import { pluralize } from './shared';
import type { BridgeStatus, ReadyCheck, Worker } from './types';

// Mirrors the heartbeat contract in packages/shared-config/src/heartbeat.ts: a key older than 2x the
// publish interval is "behind", and it disappears once the TTL elapses, so "crit" tracks the TTL.
const WORKER_OK_MS = 2 * HEARTBEAT_INTERVAL_MS;

const WORKER_STALE_MS = HEARTBEAT_TTL_SECONDS * 1_000;

/**
 * Russian status for the `error` code of `GET /api/v1/host/bridge-status`. The API sends a stable
 * code, never the raw socket error; an unknown code reads as a plain «отключён».
 */
function bridgeErrorText(code: string | undefined): string {
  return code === 'bridge_unreachable' ? 'недоступен' : 'отключён';
}

interface ConnectionRow {
  key: string;
  group: 'core' | 'workers';
  name: string;
  state: StatusState;
  status: string;
  /** Коротко для строки сбоя: «12с назад · pid 1». В окне воркеров те же факты разобраны по полям. */
  detail?: string;
  ageSeconds?: number;
  pid?: number;
  startedAt?: string;
}

/**
 * Rows of the «Соединения» card.
 *
 * @param workersError Set when the workers list could not be fetched: worker rows are then left
 *   out, since «нет пульса» for every expected worker would report a failed request as failed workers.
 */
export function buildConnectionRows(
  ready: ReadyCheck | null,
  bridge: BridgeStatus | null,
  workers: Worker[],
  readyError: string | null,
  workersError: string | null = null,
): ConnectionRow[] {
  const rows: ConnectionRow[] = [];

  // `/ready` failing outright (API/Redis outage) is not the same as a check reporting unhealthy; it must not read as «нет данных».
  const pgState = ready?.checks.postgres;
  rows.push({
    key: 'postgres',
    group: 'core',
    name: 'PostgreSQL',
    status:
      pgState === 'ok'
        ? 'здоров'
        : pgState
          ? 'недоступен'
          : readyError
            ? 'ошибка проверки'
            : 'нет данных',
    state: pgState === 'ok' ? 'good' : pgState || readyError ? 'crit' : 'idle',
  });

  const redisState = ready?.checks.redis;
  rows.push({
    key: 'redis',
    group: 'core',
    name: 'Redis',
    status:
      redisState === 'ok'
        ? 'здоров'
        : redisState
          ? 'недоступен'
          : readyError
            ? 'ошибка проверки'
            : 'нет данных',
    state: redisState === 'ok' ? 'good' : redisState || readyError ? 'crit' : 'idle',
  });

  rows.push({
    key: 'bridge',
    group: 'core',
    name: 'panel-host-bridge',
    status: bridge?.connected ? 'подключён' : bridgeErrorText(bridge?.error),
    detail: bridge?.connected
      ? `RTT ${bridge.round_trip_ms ?? '?'} мс${bridge.version ? ` · v${bridge.version}` : ''}`
      : undefined,
    state: bridge?.connected ? 'good' : 'crit',
  });

  if (workersError) return rows;

  const expected = ['rcon', 'log-ingest', 'audit-archiver', 'event-partition'];
  const byName = new Map(workers.map((w) => [w.name, w]));
  // `expected` names only the best-known workers; others (scheduler, backup, ban-sync, ...) also write
  // a heartbeat and must not be dropped just because they are not in that list.
  const extraNames = workers
    .map((w) => w.name)
    .filter((name) => !expected.includes(name))
    .sort((a, b) => a.localeCompare(b));
  for (const name of [...expected, ...extraNames]) {
    const w = byName.get(name);
    if (!w) {
      rows.push({
        key: `worker-${name}`,
        group: 'workers',
        name: `worker-${name}`,
        status: 'нет пульса',
        state: 'crit',
      });
      continue;
    }
    const state: StatusState =
      w.age_ms > WORKER_STALE_MS ? 'crit' : w.age_ms > WORKER_OK_MS ? 'warn' : 'good';
    rows.push({
      key: `worker-${name}`,
      group: 'workers',
      name: `worker-${name}`,
      status: w.status ?? 'жив',
      detail: `${Math.round(w.age_ms / 1000)}с назад · pid ${w.pid}`,
      ageSeconds: Math.round(w.age_ms / 1000),
      pid: w.pid,
      startedAt: w.started_at || undefined,
      state,
    });
  }

  return rows;
}

export const ConnectionsHealth = memo(function ConnectionsHealth({
  rows,
  healthyCount,
  totalCount,
  workersError,
}: {
  rows: ConnectionRow[];
  healthyCount: number;
  totalCount: number;
  workersError: string | null;
}) {
  const summaryState: StatusState =
    healthyCount === totalCount ? 'good' : healthyCount > 0 ? 'warn' : 'crit';
  const core = rows.filter((row) => row.group === 'core');
  const workers = rows.filter((row) => row.group === 'workers');
  // Сбой и отставание видны сразу. Здоровый хвост воркеров — одна строка, подробности в окне.
  const workerAttention = workers.filter((row) => row.state !== 'good');
  const workerCalm = workers.filter((row) => row.state === 'good');

  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Соединения"
        actions={
          <StatusBadge
            state={summaryState}
            label={`${healthyCount} из ${totalCount} здоровы`}
            size="sm"
          />
        }
      />
      <CardBody padding="sm" className="space-y-3">
        {workersError ? (
          // Список воркеров не загрузился: без баннера все воркеры молча падали бы в «нет пульса».
          <InlineBanner
            tone="warn"
            title="Не удалось получить список воркеров"
            description={workersError}
          />
        ) : null}
        <ConnectionList rows={core} />
        {workerAttention.length > 0 ? <ConnectionList rows={workerAttention} /> : null}
        {workerCalm.length > 0 ? <HealthyWorkers rows={workerCalm} /> : null}
      </CardBody>
    </Card>
  );
});

/**
 * Имя строки: процессы (`worker-rcon`, `panel-host-bridge`) — техническим шрифтом через общий `Code`,
 * как в настройках сервера; PostgreSQL и Redis — обычным текстом. Само имя не меняется.
 */
function ConnectionName({ row }: { row: ConnectionRow }) {
  return row.group === 'workers' || row.key === 'bridge' ? (
    <Code>{row.name}</Code>
  ) : (
    <>{row.name}</>
  );
}

function ConnectionList({ rows }: { rows: ConnectionRow[] }) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-ctl border border-line">
      {rows.map((row) => (
        <li key={row.key} className="flex items-center gap-2 px-2.5 py-1.5">
          <span className="min-w-0 flex-1 truncate text-xs text-ink">
            <ConnectionName row={row} />
          </span>
          {row.state !== 'good' && row.detail ? (
            <span className="shrink-0 whitespace-nowrap text-2xs text-ink-3" title={row.detail}>
              {row.detail}
            </span>
          ) : null}
          <StatusDot state={row.state} label={row.status} size="sm" />
        </li>
      ))}
    </ul>
  );
}

function HealthyWorkers({ rows }: { rows: ConnectionRow[] }) {
  const [open, setOpen] = useState(false);
  const count = rows.length;
  const countLabel = `${count} ${pluralize(count, 'воркер', 'воркера', 'воркеров')}`;

  // Окно — не сосед кнопки в `space-y`: иначе у строки появляется нижний отступ и карточка растёт.
  return (
    <div>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-ctl border border-line px-2.5 py-1.5 text-left transition-colors duration-150 hover:bg-raised/40 pointer-coarse:min-h-10"
      >
        <span className="min-w-0 flex-1 truncate text-xs text-ink">{countLabel}</span>
        <StatusDot state="good" label="живы" size="sm" />
        <ChevronRightIcon className="size-3.5 text-ink-3" />
      </button>
      {open ? (
        <Modal
          open
          onClose={() => setOpen(false)}
          title="Воркеры"
          description={`${countLabel} живы`}
          closeLabel="Закрыть"
          size="md"
        >
          <ul className="divide-y divide-line overflow-hidden rounded-ctl border border-line">
            {rows.map((row) => (
              <li key={row.key} className="space-y-1.5 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs text-ink">
                    <ConnectionName row={row} />
                  </span>
                  <StatusDot state={row.state} label={row.status} size="sm" />
                </div>
                <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-2xs">
                  {row.ageSeconds != null ? (
                    <WorkerFact term="Пульс">{row.ageSeconds}с назад</WorkerFact>
                  ) : null}
                  {row.pid != null ? (
                    <WorkerFact term="PID">
                      <span className="font-mono">{row.pid}</span>
                    </WorkerFact>
                  ) : null}
                  {row.startedAt ? (
                    <WorkerFact term="Запущен">
                      {formatAbsolute(row.startedAt) ?? row.startedAt}
                    </WorkerFact>
                  ) : null}
                </dl>
              </li>
            ))}
          </ul>
        </Modal>
      ) : null}
    </div>
  );
}

function WorkerFact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{term}</dt>
      <dd className="text-ink-2">{children}</dd>
    </>
  );
}
