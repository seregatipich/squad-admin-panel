'use client';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { ForceStopDialog } from '@/components/ForceStopDialog';
import { UpdateProgressModal } from '@/components/UpdateProgressModal';
import {
  AlertDialog,
  Button,
  ButtonLink,
  ChevronDownIcon,
  GroupedList,
  IconButton,
  InlineBanner,
  Menu,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import { lifecycleConfirmBody } from '../../lifecycle-confirm';
import { describeServerApiError } from '../../server-errors';
import { useServerPermissions } from '../../use-server-permissions';

interface ServerSnapshot {
  display_name: string;
  status: string;
  /** `external` — размещён вне панели: жизненным циклом управляет его хост. */
  runtime?: string;
}

/** Ответ `GET /api/v1/servers/:id`: только поля, которые нужны кнопкам. */
interface ServerDetail {
  server: ServerSnapshot;
  a2s_status?: { players?: number } | null;
  rcon_status?: { player_count?: number } | null;
}

type Lifecycle = 'start' | 'stop' | 'restart' | 'delete';

const ACTION_LABEL: Record<Lifecycle, string> = {
  start: 'Старт',
  stop: 'Стоп',
  restart: 'Рестарт',
  delete: 'Удаление',
};

const POLL_INTERVAL_MS = 3000;

/**
 * Управление жизненным циклом сервера: старт, стоп (обычный и принудительный),
 * рестарт, обновление игры и удаление.
 *
 * Живёт в «Настройках», а не на обзоре: к кнопкам обращаются редко, а обзор
 * отдан тому, что меняется во время матча. Статус сервера нужен только для
 * того, чтобы включать и выключать кнопки, поэтому компонент сам опрашивает
 * `GET /api/v1/servers/:id` и слушает `server.status` — после старта кнопки
 * переключаются без перезагрузки страницы.
 *
 * @param serverId — uuid сервера.
 */
export function ServerControls({ serverId }: { serverId: string }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [forceStopOpen, setForceStopOpen] = useState(false);
  const [dangerMenuOpen, setDangerMenuOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'stop' | 'restart' | null>(null);
  const { can } = useServerPermissions();
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateRunning, setUpdateRunning] = useState(false);

  // `server.status` already pushes every status change live (below); this
  // poll is only a backstop, so it skips ticks while the tab is hidden instead
  // of hammering the bridge/docker daemon for a screen no one is watching
  // (#641). The hook also never lets a tick overlap a request still in flight:
  // the route is expensive (containerInspect + docker stats via the privileged
  // bridge) and must not pile up behind a slow response.
  const snapshot = useApiResource<ServerDetail>(`/api/v1/servers/${serverId}`, {
    intervalMs: POLL_INTERVAL_MS,
    pauseWhenHidden: true,
  });
  const server = snapshot.data?.server ?? null;
  const pollErr = snapshot.errorMessage;
  const { refresh, setData: setSnapshot } = snapshot;

  const onLiveStatus = useCallback(
    (event: { data: { server_id: string; status: string } }) => {
      if (event.data.server_id !== serverId) return;
      setSnapshot((prev) =>
        prev ? { ...prev, server: { ...prev.server, status: event.data.status } } : prev,
      );
    },
    [serverId, setSnapshot],
  );
  useLiveSubscription('server.status', onLiveStatus);

  if (!server) return null;

  const external = server.runtime === 'external';
  // A pending or failed server has no container: the install has to be
  // (re)run before it can start, so the Start button gives way to a retry link.
  const needsInstall = server.status === 'pending' || server.status === 'failed';
  const canStart = server.status === 'stopped' || server.status === 'ready';
  const canStop = server.status === 'running' || server.status === 'starting';
  const onlinePlayers =
    server.status === 'running'
      ? (snapshot.data?.a2s_status?.players ?? snapshot.data?.rcon_status?.player_count ?? null)
      : null;

  async function action(name: Lifecycle) {
    setActing(name);
    try {
      const method = name === 'delete' ? 'DELETE' : 'POST';
      const r = await apiResult<unknown>(
        `/api/v1/servers/${serverId}${name === 'delete' ? '' : `/${name}`}`,
        { method, json: method === 'POST' ? {} : undefined, discardBody: true },
      );
      if (!r.ok) {
        setErr(`Не удалось выполнить «${ACTION_LABEL[name]}»: ${describeServerApiError(r.error)}`);
      } else {
        setErr(null);
        if (name === 'delete') {
          // У внешнего сервера нет резервной копии конфигов — в архиве смотреть нечего.
          router.push(external ? '/servers' : `/servers/archive/${serverId}`);
          return;
        }
      }
      await refresh();
    } catch (e) {
      setErr(`Не удалось выполнить «${ACTION_LABEL[name]}»: ${describeServerApiError(e)}`);
    } finally {
      setActing(null);
    }
  }

  async function startUpdate() {
    if (updateRunning) {
      setUpdateModalOpen(true);
      return;
    }
    setActing('update');
    try {
      const r = await apiResult<unknown>(`/api/v1/servers/${serverId}/update`, {
        method: 'POST',
        discardBody: true,
      });
      if (!r.ok) {
        const body = r.error.jsonBody<{ error?: string; server_ids?: string[] }>();
        // The depot is one volume shared by every server on the host, so the
        // API refuses while any other server is live (#20).
        if (body?.error === 'servers_running') {
          setErr(
            `Обновление меняет общий depot всех серверов хоста. Сначала остановите запущенные серверы: ${body.server_ids?.length ?? 0}.`,
          );
          return;
        }
        if (body?.error === 'depot_update_in_progress') {
          setUpdateRunning(true);
          setUpdateModalOpen(true);
          return;
        }
        setErr(describeServerApiError(r.error));
        return;
      }
      setUpdateRunning(true);
      setUpdateModalOpen(true);
    } catch (e) {
      setErr(describeServerApiError(e));
    } finally {
      setActing(null);
    }
  }

  return (
    <div className="space-y-3">
      {(err ?? pollErr) ? <InlineBanner tone="crit" title={err ?? pollErr ?? ''} /> : null}
      <GroupedList
        title="Управление"
        footnote={
          external
            ? 'Внешний сервер: запуск и остановка выполняются на его хосте, панель управляет им по RCON.'
            : undefined
        }
      >
        {/* Опасное действие отодвинуто в правый край и не соседствует с
            «Рестартом»: промах мышью не должен стоить сервера. */}
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          {external ? null : (
            <div className="mr-auto flex flex-wrap items-center gap-2">
              {needsInstall ? (
                can('server:install') ? (
                  <ButtonLink href={`/servers/new?retry=${serverId}`} variant="primary">
                    {server.status === 'failed' ? 'Повторить установку' : 'Установить'}
                  </ButtonLink>
                ) : null
              ) : can('server:start') ? (
                <Button
                  variant="primary"
                  onClick={() => action('start')}
                  disabled={!canStart || !!acting}
                  loading={acting === 'start'}
                >
                  Старт
                </Button>
              ) : null}
              {can('server:stop') ? (
                <div className="flex items-center gap-1">
                  <Button
                    onClick={() => setConfirmAction('stop')}
                    disabled={!canStop || !!acting}
                    loading={acting === 'stop'}
                  >
                    Стоп
                  </Button>
                  <IconButton
                    icon={<ChevronDownIcon />}
                    label="Принудительная остановка"
                    disabled={!canStop || !!acting}
                    onClick={() => setForceStopOpen(true)}
                  />
                </div>
              ) : null}
              {can('server:restart') ? (
                <Button
                  onClick={() => setConfirmAction('restart')}
                  disabled={!canStop || !!acting}
                  loading={acting === 'restart'}
                >
                  Рестарт
                </Button>
              ) : null}
              {can('server:update') &&
              (server.status === 'stopped' || server.status === 'ready' || updateRunning) ? (
                <Button onClick={() => void startUpdate()} disabled={acting !== null}>
                  {acting === 'update'
                    ? 'Запуск обновления...'
                    : updateRunning
                      ? 'Обновление... (открыть лог)'
                      : 'Обновить игру'}
                </Button>
              ) : null}
            </div>
          )}
          {can('server:delete') ? (
            <div className="ml-auto">
              <Menu
                trigger={{ label: 'Опасная зона' }}
                open={dangerMenuOpen}
                onOpenChange={setDangerMenuOpen}
                align="end"
                items={[
                  {
                    kind: 'action',
                    label: 'Удалить сервер',
                    hint: external ? 'Сервер будет убран из панели' : 'Файлы на диске будут стёрты',
                    tone: 'destructive',
                    disabled: !!acting,
                    onSelect: () => setDeleteOpen(true),
                  },
                ]}
              />
            </div>
          ) : null}
        </div>
      </GroupedList>

      <UpdateProgressModal
        open={updateModalOpen}
        onOpenChange={setUpdateModalOpen}
        wsUrl="/api/v1/depot/progress/ws"
        title="Обновление игры"
        onDone={() => {
          setUpdateRunning(false);
          void refresh();
        }}
      />

      <ForceStopDialog
        open={forceStopOpen}
        onOpenChange={setForceStopOpen}
        serverName={server.display_name}
        onConfirm={async () => {
          const r = await apiResult<unknown>(`/api/v1/servers/${serverId}/force-stop`, {
            method: 'POST',
            discardBody: true,
          });
          // The dialog shows this message, so it must already be Russian.
          if (!r.ok) throw new Error(describeServerApiError(r.error));
          void refresh();
        }}
      />

      <AlertDialog
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        title={confirmAction === 'restart' ? 'Перезапустить сервер' : 'Остановить сервер'}
        body={
          confirmAction
            ? lifecycleConfirmBody(server.display_name, confirmAction, onlinePlayers)
            : ''
        }
        confirmLabel={confirmAction === 'restart' ? 'Перезапустить' : 'Остановить'}
        cancelLabel="Отмена"
        tone="destructive"
        onConfirm={() => {
          if (!confirmAction) return;
          const next = confirmAction;
          setConfirmAction(null);
          void action(next);
        }}
      />

      {/* Удаление стирает файлы сервера с диска, поэтому здесь стоит ввод
          точного имени — необратимую операцию нельзя запустить не глядя. */}
      <AlertDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Удалить сервер"
        body={
          external
            ? 'Сервер будет убран из панели: опрос RCON остановится, история игроков останется. На хосте самого сервера ничего не изменится.'
            : 'Файлы сервера на диске будут стёрты. Резервная копия .cfg останется в архиве серверов.'
        }
        confirmLabel="Удалить сервер"
        cancelLabel="Отмена"
        tone="destructive"
        busy={acting === 'delete'}
        challenge={{
          expected: server.display_name,
          label: 'Введите имя сервера',
          hint: `Ожидается: ${server.display_name}`,
        }}
        onConfirm={async () => {
          await action('delete');
          setDeleteOpen(false);
        }}
      />
    </div>
  );
}
