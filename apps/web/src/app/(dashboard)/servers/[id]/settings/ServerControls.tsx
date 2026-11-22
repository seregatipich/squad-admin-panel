'use client';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { ForceStopDialog } from '@/components/ForceStopDialog';
import { SettingRow, SettingsCard } from '@/components/templates';
import { UpdateProgressModal } from '@/components/UpdateProgressModal';
import { AlertDialog, Button, ButtonLink, InlineBanner } from '@/components/ui';
import { apiResult } from '@/lib/api';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import { lifecycleConfirmBody } from '../../lifecycle-confirm';
import { describeServerApiError } from '../../server-errors';
import { useServerPermissions } from '../../use-server-permissions';
import { withCode } from './sections';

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
 * Управление жизненным циклом сервера: старт, стоп (обычный и принудительный), рестарт, обновление игры и удаление.
 * Статус нужен только для включения кнопок, поэтому компонент опрашивает `GET /api/v1/servers/:id` и слушает `server.status`.
 *
 * @param serverId — uuid сервера.
 */
/**
 * Управление процессом сервера и его «Опасная зона».
 *
 * @param dangerSlot Куда вывести «Опасную зону» — последний раздел страницы настроек (§1.2, §2.B).
 *   Без него карточка идёт сразу под «Управлением».
 */
export function ServerControls({
  serverId,
  dangerSlot,
}: {
  serverId: string;
  dangerSlot?: HTMLElement | null;
}) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [forceStopOpen, setForceStopOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'stop' | 'restart' | null>(null);
  const { can } = useServerPermissions();
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateRunning, setUpdateRunning] = useState(false);
  const [confirmUpdate, setConfirmUpdate] = useState(false);

  // `server.status` already pushes changes live; this poll is a backstop that skips hidden-tab ticks and never overlaps an in-flight
  // request (containerInspect + docker stats via the bridge are expensive).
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
        // The depot is shared by every server, so the API refuses while any other is live.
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

  const canForceStop = !external && can('server:stop');
  const danger =
    can('server:delete') || canForceStop ? (
      <SettingsCard
        danger
        title="Опасная зона"
        description="Действия, которые нельзя отменить или которые обрывают игру без предупреждения."
      >
        {canForceStop ? (
          <SettingRow
            label="Принудительная остановка"
            description="Убить процесс без корректного завершения матча — когда обычный «Стоп» не помогает."
          >
            <Button
              variant="destructive"
              size="sm"
              disabled={!canStop || !!acting}
              onClick={() => setForceStopOpen(true)}
            >
              Принудительная остановка
            </Button>
          </SettingRow>
        ) : null}
        {can('server:delete') ? (
          <SettingRow
            label="Удалить сервер"
            description={external ? 'Сервер будет убран из панели' : 'Файлы на диске будут стёрты'}
          >
            <Button
              variant="destructive"
              size="sm"
              disabled={!!acting}
              onClick={() => setDeleteOpen(true)}
            >
              Удалить сервер…
            </Button>
          </SettingRow>
        ) : null}
      </SettingsCard>
    ) : null;

  return (
    <div className="space-y-3">
      {(err ?? pollErr) ? <InlineBanner tone="crit" title={err ?? pollErr ?? ''} /> : null}
      <SettingsCard
        title="Управление"
        description={
          external
            ? 'Внешний сервер: запуск и остановка выполняются на его хосте, панель управляет им по RCON.'
            : 'Запуск, остановка, перезапуск и обновление игры.'
        }
      >
        {external ? null : (
          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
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
              <Button
                onClick={() => setConfirmAction('stop')}
                disabled={!canStop || !!acting}
                loading={acting === 'stop'}
              >
                Стоп
              </Button>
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
              <Button
                onClick={() => (updateRunning ? void startUpdate() : setConfirmUpdate(true))}
                disabled={acting !== null}
                title="Обновить Squad через SteamCMD"
              >
                {acting === 'update'
                  ? 'Запуск обновления...'
                  : updateRunning
                    ? 'Обновление... (открыть лог)'
                    : 'Обновить Squad'}
              </Button>
            ) : null}
          </div>
        )}
      </SettingsCard>
      {/* «Опасная зона» — всегда последняя на странице (§1.2): страница даёт для неё место
          в конце, а без места карточка остаётся здесь. */}
      {danger ? (dangerSlot ? createPortal(danger, dangerSlot) : danger) : null}

      <UpdateProgressModal
        open={updateModalOpen}
        onOpenChange={setUpdateModalOpen}
        wsUrl="/api/v1/depot/progress/ws"
        title="Обновление Squad"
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
        onConfirm={() => {
          if (!confirmAction) return;
          const next = confirmAction;
          setConfirmAction(null);
          void action(next);
        }}
      />

      {/* Обновление меняет общий depot хоста, а не один сервер: перед ним — предупреждение
          (recheck, условие 2). По подтверждению — тот же запуск, что и раньше. */}
      <AlertDialog
        open={confirmUpdate}
        onClose={() => setConfirmUpdate(false)}
        title="Обновить Squad"
        body="Обновление меняет общий depot Squad на этом хосте: новую версию игры получат все серверы хоста, а не только этот. Запущенные серверы нужно остановить заранее; пока идёт обновление, серверы хоста не запустить."
        confirmLabel="Обновить"
        onConfirm={() => {
          setConfirmUpdate(false);
          void startUpdate();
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
            : withCode(
                'Файлы сервера на диске будут стёрты. Резервная копия .cfg останется в архиве серверов.',
              )
        }
        confirmLabel="Удалить сервер"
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
