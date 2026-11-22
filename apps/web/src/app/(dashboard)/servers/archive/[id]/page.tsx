'use client';
import { use, useMemo, useState } from 'react';
import { RelativeTime } from '@/app/(dashboard)/dashboard/RelativeTime';
import { PlayerIdentityCell } from '@/components/PlayerIdentityCell';
import { DetailHeader } from '@/components/templates';
import {
  ArchiveIcon,
  Badge,
  Button,
  ButtonLink,
  Card,
  CardHeader,
  EmptyState,
  formatAbsolute,
  GroupedList,
  GroupedRow,
  InlineBanner,
  Modal,
  PageContainer,
  SearchField,
  Skeleton,
  StatTile,
  StatusDot,
} from '@/components/ui';
import { apiFetch, describeHttpError } from '@/lib/api';
import { useDetailCrumb } from '@/lib/detail-crumb';
import { useApiResource } from '@/lib/use-polled-resource';

interface ArchiveServer {
  id: string;
  display_name: string;
  slug: string;
  description: string | null;
  deleted_at: string;
  deleted_by_steam_id64: string | null;
  deletion_backup_marker_id: string | null;
  tags: string[] | null;
}

interface ArchiveSettings {
  install_path: string;
  game_port: number;
  query_port: number;
  beacon_port: number;
  rcon_port: number;
  max_players: number;
  tickrate: number;
  multihome: string | null;
}

interface BackupRow {
  id: string;
  filename: string;
  sha256_hex: string;
  message: string | null;
  created_at: string;
  author_steam_id64: string | null;
  author_label: string | null;
}

interface ArchiveDetail {
  server: ArchiveServer;
  settings: ArchiveSettings | null;
  backups: BackupRow[];
}

interface BackupContent {
  id: string;
  filename: string;
  content: string;
  sha256_hex: string;
  created_at: string;
  message: string | null;
}

const PORT_FIELDS: ReadonlyArray<readonly [keyof ArchiveSettings, string]> = [
  ['game_port', 'Игровой порт'],
  ['query_port', 'Порт запросов'],
  ['beacon_port', 'Порт маяка'],
  ['rcon_port', 'Порт RCON'],
];

export default function ArchiveDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const archive = useApiResource<ArchiveDetail>(`/api/v1/servers/archive/${id}`);
  const data = archive.data ?? null;
  const err = archive.errorMessage;
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<BackupContent | null>(null);
  const [loadingFile, setLoadingFile] = useState<string | null>(null);
  const [fileQuery, setFileQuery] = useState('');

  async function viewFile(filename: string) {
    setLoadingFile(filename);
    setFileErr(null);
    try {
      const body = await apiFetch<BackupContent>(
        `/api/v1/servers/archive/${id}/configs/${encodeURIComponent(filename)}`,
      );
      setOpenFile(body);
    } catch (e) {
      setFileErr(`Не удалось открыть файл ${filename}: ${describeHttpError(e)}`);
    } finally {
      setLoadingFile(null);
    }
  }

  const server = data?.server;
  // Крошка «Серверы / Архив / <имя сервера>», как у клана (ревью П6 W7).
  useDetailCrumb(`/servers/archive/${id}`, server?.display_name);
  const settings = data?.settings ?? null;
  const backups = data?.backups ?? [];
  const hasBackupMarker = Boolean(server?.deletion_backup_marker_id);
  const filteredBackups = useMemo(() => {
    const needle = fileQuery.trim().toLowerCase();
    if (!needle) return backups;
    return backups.filter(
      (row) =>
        row.filename.toLowerCase().includes(needle) ||
        (row.message ?? '').toLowerCase().includes(needle),
    );
  }, [backups, fileQuery]);

  const fileSearch =
    backups.length > 3 ? (
      <SearchField
        value={fileQuery}
        onCommit={setFileQuery}
        label="Поиск по файлам бэкапа"
        placeholder="Имя файла или сообщение…"
        clearLabel="Очистить поиск файлов"
      />
    ) : null;

  return (
    <PageContainer width="wide">
      <DetailHeader
        title={server ? server.display_name : 'Сервер из архива'}
        description={
          server
            ? 'Снимок настроек и бэкап конфигов на момент удаления.'
            : 'Загружается запись архива…'
        }
        backHref="/servers/archive"
        backLabel="К архиву"
        badges={
          server ? (
            <Badge tone={hasBackupMarker ? 'good' : 'warn'}>
              {hasBackupMarker ? 'есть бэкап' : 'без бэкапа'}
            </Badge>
          ) : undefined
        }
        meta={
          server ? (
            <>
              <span>{server.slug}</span>
              <span>
                Удалён <RelativeTime ts={server.deleted_at} />
                {server.deleted_by_steam_id64 ? ' · оператором панели' : ' · системой'}
              </span>
            </>
          ) : undefined
        }
        actions={
          server ? (
            <ButtonLink href={`/servers/archive/${server.id}/restore`} variant="primary">
              Восстановить сервер
            </ButtonLink>
          ) : undefined
        }
      />

      {err && (
        <InlineBanner
          tone="crit"
          title="Не удалось получить запись архива"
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

      {fileErr && <InlineBanner tone="crit" title={fileErr} />}

      {data ? (
        <InlineBanner
          tone="info"
          title="Восстановление — это новый сервер"
          description="Мастер создаёт отдельную запись со статусом «ожидает», подставляет сохранённые порты и накладывает файлы из этого бэкапа. License.cfg и Rcon.cfg заново задаются при установке."
        />
      ) : null}

      {data ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile size="sm" label="Файлов в бэкапе" value={backups.length} tone="accent" />
          <StatTile
            size="sm"
            label="Игровой порт"
            value={settings?.game_port ?? '—'}
            tone="neutral"
          />
          <StatTile size="sm" label="Слотов" value={settings?.max_players ?? '—'} tone="good" />
          <StatTile size="sm" label="Тикрейт" value={settings?.tickrate ?? '—'} tone="neutral" />
        </div>
      ) : null}

      {!data ? (
        err ? null : (
          <div className="grid gap-3 lg:grid-cols-2">
            <Skeleton variant="card" count={1} label="Загружается запись архива" />
            <Skeleton variant="card" count={1} />
          </div>
        )
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <GroupedList title="Об архиве">
            <GroupedRow label="Идентификатор" control={<Value>{server?.slug}</Value>} />
            <GroupedRow label="UUID" control={<Value className="break-all">{server?.id}</Value>} />
            <GroupedRow
              label="Удалён"
              control={
                server?.deleted_at ? (
                  <Value title={formatAbsolute(server.deleted_at) ?? undefined}>
                    <RelativeTime ts={server.deleted_at} />
                  </Value>
                ) : (
                  <Value>—</Value>
                )
              }
            />
            <GroupedRow
              label="Кто удалил"
              control={
                server?.deleted_by_steam_id64 ? (
                  // Ника оператора в записи архива нет: подпись словами, SteamID64 — второй строкой (W11).
                  <PlayerIdentityCell
                    name="Оператор панели"
                    playerId={server.deleted_by_steam_id64}
                  />
                ) : (
                  <Value>система или запись не сохранилась</Value>
                )
              }
            />
            <GroupedRow
              label="Теги"
              control={
                server?.tags?.length ? (
                  <span className="flex flex-wrap gap-1">
                    {server.tags.map((tag) => (
                      <Badge key={tag} size="sm">
                        {tag}
                      </Badge>
                    ))}
                  </span>
                ) : (
                  <Value>—</Value>
                )
              }
            />
            {server?.description ? (
              <GroupedRow
                label="Описание"
                control={<span className="text-sm text-ink-2">{server.description}</span>}
              />
            ) : null}
            {settings ? (
              <GroupedRow
                label="Путь установки"
                // Under the label, wrapping anywhere: a long path in the right-hand control slot
                // cannot shrink and ran over the label on a phone (BUG-10).
                description={<Value className="break-all">{settings.install_path}</Value>}
              />
            ) : (
              <GroupedRow label="Настройки не сохранились" />
            )}
          </GroupedList>

          <GroupedList title="Сеть и слоты">
            {settings ? (
              <>
                {PORT_FIELDS.map(([key, label]) => (
                  <GroupedRow key={key} label={label} control={<Value>{settings[key]}</Value>} />
                ))}
                <GroupedRow
                  label="Максимум игроков"
                  control={<Value>{settings.max_players}</Value>}
                />
                <GroupedRow label="Тикрейт" control={<Value>{settings.tickrate}</Value>} />
                <GroupedRow
                  label="Multihome"
                  control={<Value>{settings.multihome ?? '—'}</Value>}
                />
                <GroupedRow
                  label="Маркер бэкапа"
                  control={
                    <StatusDot
                      state={hasBackupMarker ? 'good' : 'idle'}
                      label={
                        hasBackupMarker
                          ? 'Бэкап конфигов сохранён перед удалением'
                          : 'Маркер бэкапа отсутствует'
                      }
                      size="sm"
                    />
                  }
                />
              </>
            ) : (
              <GroupedRow label="Снимок портов недоступен" />
            )}
          </GroupedList>
        </div>
      )}

      {data ? (
        <Card padding="none" as="section">
          <CardHeader title="Бэкап конфигов" count={backups.length} />
          {backups.length === 0 ? (
            <EmptyState
              title="Бэкап пуст"
              description="Конфиги не сохранились перед удалением сервера. Восстановление перенесёт только метаданные и порты."
            />
          ) : (
            <>
              {fileSearch ? (
                <div className="border-b border-line px-4 py-3">{fileSearch}</div>
              ) : null}
              {filteredBackups.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    variant="filtered"
                    title="Файлов не найдено"
                    description="По запросу нет совпадений среди файлов бэкапа."
                    action={<Button onClick={() => setFileQuery('')}>Сбросить поиск</Button>}
                  />
                </div>
              ) : (
                <ul
                  className="overflow-hidden rounded-b-card border-t border-line"
                  aria-label="Файлы конфигов из бэкапа"
                >
                  {filteredBackups.map((row) => (
                    <li
                      key={row.id}
                      className="border-b border-line transition-colors last:border-b-0 hover:bg-raised/40"
                    >
                      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
                        <div className="flex min-w-0 flex-1 items-start gap-3">
                          <span className="grid size-10 shrink-0 place-items-center rounded-ctl bg-indigo-500/15 text-indigo-300">
                            <ArchiveIcon className="size-4" aria-hidden />
                          </span>
                          <div className="min-w-0 flex-1 space-y-1">
                            <Button
                              variant="plain"
                              size="sm"
                              className="h-auto justify-start p-0 font-mono text-sm"
                              loading={loadingFile === row.filename}
                              onClick={() => viewFile(row.filename)}
                            >
                              {row.filename}
                            </Button>
                            <p className="text-2xs text-ink-3">
                              SHA-256 {row.sha256_hex.slice(0, 12)}…
                              {row.message ? ` · ${row.message}` : ''}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center justify-between gap-3 text-xs text-ink-3 sm:flex-col sm:items-end">
                          <time
                            dateTime={row.created_at}
                            title={formatAbsolute(row.created_at) ?? ''}
                          >
                            {formatAbsolute(row.created_at) ?? '—'}
                          </time>
                          <Button
                            size="sm"
                            variant="plain"
                            loading={loadingFile === row.filename}
                            onClick={() => viewFile(row.filename)}
                          >
                            Открыть
                          </Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Card>
      ) : null}

      <Modal
        open={openFile !== null}
        onClose={() => setOpenFile(null)}
        size="lg"
        title={openFile?.filename ?? ''}
        description={openFile ? `SHA-256: ${openFile.sha256_hex.slice(0, 12)}` : undefined}
        closeLabel="Закрыть просмотр файла"
        footer={<Button onClick={() => setOpenFile(null)}>Закрыть</Button>}
      >
        <pre className="whitespace-pre-wrap break-all font-mono text-xs">{openFile?.content}</pre>
      </Modal>
    </PageContainer>
  );
}

function Value({
  children,
  className,
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span className={`font-mono text-xs text-ink-2 ${className ?? ''}`} title={title}>
      {children}
    </span>
  );
}
