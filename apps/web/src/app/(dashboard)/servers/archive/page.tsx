'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { RelativeTime } from '@/app/(dashboard)/dashboard/RelativeTime';
import { PlayerIdLine } from '@/components/PlayerIdentityCell';
import {
  ArchiveIcon,
  Badge,
  Button,
  ButtonLink,
  Card,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SearchField,
  SegmentedControl,
  Select,
  Skeleton,
  StatTile,
  StatusDot,
  Toolbar,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useApiResource } from '@/lib/use-polled-resource';

interface ArchiveRow {
  id: string;
  display_name: string;
  slug: string;
  description: string | null;
  status: string;
  tags?: string[];
  created_at: string;
  deleted_at: string;
  deleted_by_steam_id64: string | null;
  deletion_backup_marker_id: string | null;
}

interface ArchiveResponse {
  items: ArchiveRow[];
  total: number;
}

/** Статус на момент удаления — те же подписи, что в списке активных серверов. */
const STATUS_LABEL: Record<string, string> = {
  pending: 'ожидает',
  installing: 'установка',
  ready: 'готов',
  starting: 'запускается',
  running: 'работает',
  stopping: 'останавливается',
  stopped: 'остановлен',
  failed: 'ошибка',
};

type BackupFilter = 'all' | 'with_backup' | 'without_backup';

const RECENT_MS = 7 * 86_400_000;

function hasBackup(row: ArchiveRow): boolean {
  return row.deletion_backup_marker_id !== null;
}

function isRecentDelete(deletedAt: string): boolean {
  const ts = new Date(deletedAt).getTime();
  return Number.isFinite(ts) && Date.now() - ts < RECENT_MS;
}

export default function ArchivePage() {
  const archive = useApiResource<ArchiveResponse>('/api/v1/servers/archive');
  const data = archive.data ?? null;
  const forbidden = archive.error instanceof ApiError && archive.error.status === 403;
  const err = forbidden ? null : archive.errorMessage;

  const [q, setQ] = useState('');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [backupFilter, setBackupFilter] = useState<BackupFilter>('all');

  const allTags = useMemo(() => {
    if (!data) return [];
    return Array.from(new Set(data.items.flatMap((row) => row.tags ?? [])));
  }, [data]);

  const matched = useMemo(() => {
    if (!data) return [];
    let filtered = data.items;
    if (tagFilter) {
      filtered = filtered.filter((row) => (row.tags ?? []).includes(tagFilter));
    }
    const needle = q.trim().toLowerCase();
    if (!needle) return filtered;
    return filtered.filter(
      (row) =>
        row.display_name.toLowerCase().includes(needle) ||
        row.slug.toLowerCase().includes(needle) ||
        row.id.toLowerCase().includes(needle) ||
        (row.deleted_by_steam_id64 ?? '').includes(needle),
    );
  }, [data, q, tagFilter]);

  const rows = useMemo(() => {
    if (backupFilter === 'all') return matched;
    if (backupFilter === 'with_backup') return matched.filter(hasBackup);
    return matched.filter((row) => !hasBackup(row));
  }, [matched, backupFilter]);

  const groupCount = useMemo(() => {
    let withBackup = 0;
    let withoutBackup = 0;
    for (const row of matched) {
      if (hasBackup(row)) withBackup += 1;
      else withoutBackup += 1;
    }
    return { withBackup, withoutBackup };
  }, [matched]);

  const filtered = q.trim() !== '' || tagFilter !== null || backupFilter !== 'all';
  const resetFilters = () => {
    setQ('');
    setTagFilter(null);
    setBackupFilter('all');
  };

  const searchField = (
    <SearchField
      value={q}
      onCommit={setQ}
      label="Поиск в архиве"
      placeholder="Поиск по имени, идентификатору, ID или Steam…"
      clearLabel="Очистить поиск"
    />
  );

  const tagSelect =
    allTags.length > 0 ? (
      <Select
        aria-label="Фильтр по тегу"
        value={tagFilter ?? ''}
        onChange={(e) => setTagFilter(e.target.value || null)}
      >
        <option value="">Все теги</option>
        {allTags.map((tag) => (
          <option key={tag} value={tag}>
            {tag}
          </option>
        ))}
      </Select>
    ) : undefined;

  const summary = data ? `Показано: ${rows.length} из ${data.total}` : undefined;
  const items = data?.items ?? [];
  const withBackupCount = items.filter(hasBackup).length;
  const withoutBackupCount = items.length - withBackupCount;
  const recentCount = items.filter((row) => isRecentDelete(row.deleted_at)).length;

  if (forbidden) {
    return (
      <PageContainer>
        <PageHeader
          title="Архив серверов"
          subtitle="Удалённые серверы, снимки настроек и восстановление."
          backHref="/servers"
          backLabel="К списку серверов"
        />
        <InlineBanner
          tone="crit"
          title="Доступ запрещён"
          description={
            <>
              Требуется право <code className="font-mono">server:view</code>.
            </>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="Архив серверов"
        subtitle="Удалённые серверы, снимки настроек и восстановление."
        backHref="/servers"
        backLabel="К списку серверов"
      />

      {data ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile
            size="sm"
            label="Всего"
            value={items.length}
            tone="neutral"
            tint={backupFilter === 'all' ? 'indigo' : undefined}
            onClick={() => setBackupFilter('all')}
            actionLabel={`Показать все записи архива, ${items.length}`}
          />
          <StatTile
            size="sm"
            label="С бэкапом"
            value={withBackupCount}
            tone="good"
            tint={backupFilter === 'with_backup' ? 'emerald' : undefined}
            onClick={() => setBackupFilter('with_backup')}
            actionLabel={`Показать записи с бэкапом конфигов, ${withBackupCount}`}
          />
          <StatTile
            size="sm"
            label="За 7 дней"
            value={recentCount}
            tone="accent"
            hint="по дате удаления"
          />
          <StatTile
            size="sm"
            label="Без бэкапа"
            value={withoutBackupCount}
            tone={withoutBackupCount > 0 ? 'warn' : 'neutral'}
            tint={backupFilter === 'without_backup' ? 'amber' : undefined}
            onClick={() => setBackupFilter('without_backup')}
            actionLabel={`Показать записи без бэкапа, ${withoutBackupCount}`}
          />
        </div>
      ) : null}

      {err && (
        <InlineBanner
          tone="crit"
          title="Не удалось получить архив"
          description={err}
          action={
            <Button
              onClick={() => {
                void archive.refresh();
              }}
            >
              Повторить
            </Button>
          }
        />
      )}

      {filtered ? (
        <Toolbar
          search={searchField}
          filters={tagSelect}
          summary={summary}
          onReset={resetFilters}
          resetLabel="Сбросить фильтры"
        />
      ) : (
        <Toolbar search={searchField} filters={tagSelect} summary={summary} />
      )}

      {data ? (
        <SegmentedControl
          ariaLabel="Бэкап конфигов"
          value={backupFilter}
          onChange={(value) => setBackupFilter(value as BackupFilter)}
          items={[
            { value: 'all', label: 'Все', badge: matched.length },
            { value: 'with_backup', label: 'С бэкапом', badge: groupCount.withBackup },
            { value: 'without_backup', label: 'Без бэкапа', badge: groupCount.withoutBackup },
          ]}
        />
      ) : null}

      {!data ? (
        err ? null : (
          <ul className="overflow-hidden rounded-card border border-line bg-surface">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex gap-3 border-b border-line p-3 last:border-b-0">
                <Skeleton variant="card" className="h-16 w-28 shrink-0 rounded-ctl" />
                <div className="flex flex-1 flex-col justify-center gap-2">
                  <Skeleton
                    variant="text"
                    width="40%"
                    label={i === 0 ? 'Загружается архив серверов' : undefined}
                  />
                  <Skeleton variant="text" width="24%" />
                </div>
              </li>
            ))}
          </ul>
        )
      ) : rows.length === 0 ? (
        <Card>
          {data.items.length ? (
            <EmptyState
              variant="filtered"
              title="Ничего не нашлось"
              description="По текущему запросу и фильтру подходящих записей нет."
              action={<Button onClick={resetFilters}>Сбросить фильтры</Button>}
            />
          ) : (
            <EmptyState
              title="Удалённых серверов нет"
              description="После удаления сервер попадает сюда вместе со снимком настроек и бэкапом конфигов — отсюда же его можно восстановить."
            />
          )}
        </Card>
      ) : (
        <ul
          className="overflow-hidden rounded-card border border-line bg-surface"
          aria-label="Архив серверов"
        >
          {rows.map((row) => (
            <ArchiveListCard key={row.id} row={row} />
          ))}
        </ul>
      )}
    </PageContainer>
  );
}

function ArchiveListCard({ row }: { row: ArchiveRow }) {
  const backedUp = hasBackup(row);
  const statusLabel = STATUS_LABEL[row.status] ?? row.status;

  return (
    <li className="border-b border-line shadow-[inset_4px_0_0_var(--color-accent)] transition-colors last:border-b-0 hover:bg-raised/40">
      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
        <Link
          href={`/servers/archive/${row.id}`}
          className="relative block h-20 w-full shrink-0 overflow-hidden rounded-ctl bg-gradient-to-br from-indigo-900/90 via-indigo-800/70 to-raised no-underline sm:h-16 sm:w-36"
        >
          <span className="sr-only">{`Архив ${row.display_name}: `}</span>
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
          <div className="absolute inset-0 flex flex-col justify-between p-2">
            <span className="inline-flex w-fit items-center gap-1.5 rounded-sm bg-black/55 px-1.5 py-0.5 text-2xs font-semibold text-white backdrop-blur-sm">
              <ArchiveIcon className="size-3 text-white/90" aria-hidden />
              удалён
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-white">
                {backedUp ? 'Бэкап конфигов' : 'Без бэкапа'}
              </p>
              <p className="truncate text-2xs font-medium uppercase tracking-[0.08em] text-white/70">
                {statusLabel}
              </p>
            </div>
          </div>
        </Link>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Link
                href={`/servers/archive/${row.id}`}
                className="block truncate text-base font-semibold text-ink no-underline hover:text-accent"
              >
                {row.display_name}
              </Link>
              <p className="flex flex-wrap items-center gap-2 font-mono text-2xs text-ink-3">
                {row.slug}
                {backedUp ? (
                  <Badge tone="good" size="sm">
                    бэкап
                  </Badge>
                ) : (
                  <Badge tone="neutral" size="sm">
                    нет бэкапа
                  </Badge>
                )}
              </p>
            </div>
            <div className="shrink-0 text-right text-sm font-medium text-ink">
              <RelativeTime ts={row.deleted_at} />
            </div>
          </div>

          {row.description ? (
            <p className="line-clamp-2 text-sm text-ink-2">{row.description}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-ink-3">
            {(row.tags ?? []).map((tag) => (
              <Badge key={tag} size="sm">
                {tag}
              </Badge>
            ))}
            <StatusDot
              state={backedUp ? 'good' : 'idle'}
              label={
                backedUp ? 'Есть бэкап конфигов на момент удаления' : 'Бэкап конфигов отсутствует'
              }
              size="sm"
            />
            {row.deleted_by_steam_id64 ? (
              <span className="inline-flex min-w-0 items-center gap-1">
                удалил оператор
                <PlayerIdLine value={row.deleted_by_steam_id64} />
              </span>
            ) : (
              <span>удалён системой</span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-1 sm:border-l sm:border-line sm:pl-3">
          <ButtonLink href={`/servers/archive/${row.id}/restore`} size="sm" variant="primary">
            Восстановить
          </ButtonLink>
          <ButtonLink href={`/servers/archive/${row.id}`} size="sm" variant="plain">
            Открыть
          </ButtonLink>
        </div>
      </div>
    </li>
  );
}
