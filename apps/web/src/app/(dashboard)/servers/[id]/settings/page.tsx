'use client';

import { use, useEffect, useId, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  DateTime,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
  TextInput,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  cancelMaintenance,
  deleteServer,
  forceStopServer,
  getServer,
  patchServer,
  putLicense,
  reinstallServer,
  rotateBridgeToken,
  rotateServerListKey,
  SERVER_NAME_MAX,
  type ServerView,
  startServer,
  stopServer,
} from '@/lib/data/server-admin';
import { useHolds } from '@/lib/me-context';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  formFromServer,
  lifecycleAvailability,
  type ParamsForm,
  patchFromForm,
  stateLabel,
  stateTone,
  validateLicense,
} from './helpers';
import { useServerAction } from './useServerAction';

const POLL_MS = 5_000;

type Confirm =
  | 'stop'
  | 'restart'
  | 'force-stop'
  | 'reinstall'
  | 'delete'
  | 'bridge-token'
  | 'list-key';

/** Settings of one server on `GET/PATCH /servers/{id}` and the lifecycle routes (`servers:read/control/manage`). */
export default function ServerSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const resource = usePolledResource(
    `server-settings:${id}`,
    (signal) => getServer(id, { signal }),
    {
      intervalMs: POLL_MS,
    },
  );
  const server = resource.data;
  const manage = useHolds('servers:manage');
  const control = useHolds('servers:control');
  const action = useServerAction();
  const canManage = manage && !action.rejected;
  const canControl = control && !action.rejected;

  const [form, setForm] = useState<ParamsForm | null>(null);
  const [license, setLicense] = useState('');
  const [mode, setMode] = useState<'now' | 'round_end'>('now');
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const modeId = useId();

  // The form starts from the stored server; the 5 s refresh does not overwrite what is being typed.
  useEffect(() => {
    if (server) setForm((current) => current ?? formFromServer(server));
  }, [server]);

  const failure = resource.error && !server ? classifyLoadFailure(resource.error) : null;
  if (failure) {
    return (
      <PageContainer width="reading">
        <PageHeader title="Настройки сервера" />
        <LoadFailureState
          failure={failure}
          subject="настройки сервера"
          onRetry={() => void resource.refresh()}
        />
      </PageContainer>
    );
  }
  if (!server || !form) {
    return (
      <PageContainer width="reading">
        <PageHeader title="Настройки сервера" />
        <Skeleton variant="card" label="Загрузка настроек" />
      </PageContainer>
    );
  }

  const can = lifecycleAvailability(server.observed_state);
  // The dialog's challenge field only enables the button once the typed text equals the name.
  const serverName = server.name;
  const stopBody = { mode, message: message.trim() || undefined };

  async function run(call: () => Promise<unknown>, done: string, after?: () => void) {
    if (await action.run(call, done)) {
      after?.();
      await resource.refresh();
    }
    setConfirm(null);
  }

  async function saveParams(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!server || !form) return;
    const checked = patchFromForm(form, server as ServerView);
    if (!checked.ok) {
      action.setError(checked.error);
      return;
    }
    if (Object.keys(checked.body).length === 0) {
      action.setError('Менять нечего.');
      return;
    }
    await run(
      () => patchServer(id, checked.body),
      'Настройки сохранены. Часть изменений применится при перезапуске.',
      () => setForm(null),
    );
  }

  async function saveLicense(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = validateLicense(license);
    if (problem) {
      action.setError(problem);
      return;
    }
    await run(
      () => putLicense(id, license),
      'Лицензия сохранена.',
      () => setLicense(''),
    );
  }

  const confirmCopy: Record<Confirm, { title: string; body: string; label: string }> = {
    stop: {
      title: 'Остановить сервер',
      body: `Сервер «${server.name}» будет остановлен${mode === 'round_end' ? ' после конца раунда' : ' сразу'}.`,
      label: 'Остановить',
    },
    restart: {
      title: 'Перезапустить сервер',
      body: `Сервер «${server.name}» будет перезапущен${mode === 'round_end' ? ' после конца раунда' : ' сразу'}.`,
      label: 'Перезапустить',
    },
    'force-stop': {
      title: 'Остановить принудительно',
      body: 'Процесс будет убит без предупреждения игроков. Используйте, если обычная остановка не помогает.',
      label: 'Остановить принудительно',
    },
    reinstall: {
      title: 'Переустановить сервер',
      body: 'Файлы сервера будут установлены заново на текущей сборке. Настройки и конфиги сохранятся.',
      label: 'Переустановить',
    },
    delete: {
      title: 'Удалить сервер',
      body: 'Сервер будет остановлен и удалён вместе с файлами. Это нельзя отменить.',
      label: 'Удалить сервер',
    },
    'bridge-token': {
      title: 'Выпустить новый токен моста',
      body: 'Старый токен перестанет работать сразу. Новый получит агент сервера.',
      label: 'Выпустить токен',
    },
    'list-key': {
      title: 'Выпустить новый ключ списков',
      body: 'Старые ссылки на bans.cfg и admins.cfg сразу перестанут работать. Игровой сервер получит новый ключ и перезагрузит конфигурацию.',
      label: 'Выпустить ключ',
    },
  };

  const confirmed: Record<Confirm, () => Promise<void>> = {
    stop: () => run(() => stopServer(id, 'stop', stopBody), 'Остановка запущена.'),
    restart: () => run(() => stopServer(id, 'restart', stopBody), 'Перезапуск запущен.'),
    'force-stop': () => run(() => forceStopServer(id), 'Сервер остановлен принудительно.'),
    reinstall: () => run(() => reinstallServer(id), 'Переустановка запущена.'),
    delete: () => run(() => deleteServer(id, serverName), 'Сервер удалён.'),
    'bridge-token': () => run(() => rotateBridgeToken(id), 'Токен моста обновлён.'),
    'list-key': () => run(() => rotateServerListKey(id), 'Ключ списков обновлён.'),
  };

  return (
    <PageContainer width="reading">
      <PageHeader title="Настройки сервера" subtitle={server.name} />
      {action.notice ? <InlineBanner tone="good" title={action.notice} /> : null}
      {action.error ? <InlineBanner tone="crit" title={action.error} /> : null}
      {!canManage && !canControl ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="Для изменений нужны права servers:control и servers:manage."
        />
      ) : null}

      <Card padding="none" as="section">
        <CardHeader title="Состояние" />
        <CardBody padding="sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={stateTone(server.observed_state)}>
              {stateLabel(server.observed_state)}
            </Badge>
            <span className="text-sm text-ink-2">
              цель: {server.desired_state === 'running' ? 'работает' : 'остановлен'}
            </span>
            <span className="text-sm text-ink-2">сборка: {server.build_id ?? '—'}</span>
            {server.slot !== null ? (
              <span className="text-sm text-ink-2">слот {server.slot}</span>
            ) : null}
          </div>
          {server.maintenance ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <Badge tone="warn">Плановые работы</Badge>
              <span>
                {server.maintenance.mode === 'round_end' ? 'после раунда' : 'сразу'}, принудительно
                в <DateTime value={server.maintenance.force_at} />
              </span>
              {canControl ? (
                <Button
                  size="sm"
                  onClick={() => void run(() => cancelMaintenance(id), 'Плановые работы отменены.')}
                >
                  Отменить
                </Button>
              ) : null}
            </div>
          ) : null}
        </CardBody>
      </Card>

      {canControl || canManage ? (
        <Card padding="none" as="section">
          <CardHeader title="Управление" />
          <CardBody padding="sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <FieldRow label="Остановка и перезапуск" htmlFor={modeId}>
                <Select
                  id={modeId}
                  value={mode}
                  onChange={(event) => setMode(event.target.value as 'now' | 'round_end')}
                >
                  <option value="now">Сразу</option>
                  <option value="round_end">После конца раунда</option>
                </Select>
              </FieldRow>
              <FieldRow label="Объявление игрокам">
                <TextInput value={message} onChange={(event) => setMessage(event.target.value)} />
              </FieldRow>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {canControl ? (
                <>
                  <Button
                    variant="primary"
                    disabled={!can.start || action.busy}
                    onClick={() => void run(() => startServer(id), 'Запуск начат.')}
                  >
                    Запустить
                  </Button>
                  <Button disabled={!can.stop || action.busy} onClick={() => setConfirm('stop')}>
                    Остановить
                  </Button>
                  <Button
                    disabled={!can.restart || action.busy}
                    onClick={() => setConfirm('restart')}
                  >
                    Перезапустить
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={!can.forceStop || action.busy}
                    onClick={() => setConfirm('force-stop')}
                  >
                    Остановить принудительно
                  </Button>
                </>
              ) : null}
              {canManage ? (
                <Button
                  disabled={!can.reinstall || action.busy}
                  onClick={() => setConfirm('reinstall')}
                >
                  Переустановить
                </Button>
              ) : null}
            </div>
          </CardBody>
        </Card>
      ) : null}

      <Card padding="none" as="section">
        <CardHeader title="Параметры" />
        <CardBody padding="sm">
          <form onSubmit={saveParams} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FieldRow label="Название">
                <TextInput
                  value={form.name}
                  maxLength={SERVER_NAME_MAX}
                  disabled={!canManage}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="CPU (AllowedCPUs)" hint="Например 0-3,8; пусто — без ограничения.">
                <TextInput
                  value={form.allowedCpus}
                  disabled={!canManage}
                  onChange={(event) => setForm({ ...form, allowedCpus: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Память, МиБ" hint="От 256 до 1 048 576.">
                <TextInput
                  inputMode="numeric"
                  value={form.memoryMaxMb}
                  disabled={!canManage}
                  onChange={(event) => setForm({ ...form, memoryMaxMb: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Порог сидинга" hint="Игроков, при которых сидинг заканчивается.">
                <TextInput
                  inputMode="numeric"
                  value={form.seedLiveAt}
                  disabled={!canManage}
                  onChange={(event) => setForm({ ...form, seedLiveAt: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Гистерезис сидинга" hint="От 0 и меньше порога.">
                <TextInput
                  inputMode="numeric"
                  value={form.seedHysteresis}
                  disabled={!canManage}
                  onChange={(event) => setForm({ ...form, seedHysteresis: event.target.value })}
                />
              </FieldRow>
            </div>
            {server.ports ? (
              <p className="text-sm text-ink-2">
                Порты:{' '}
                {Object.entries(server.ports)
                  .map(([key, port]) => `${key} ${port}`)
                  .join(', ')}
              </p>
            ) : null}
            {canManage ? (
              <Button type="submit" variant="primary" loading={action.busy}>
                Сохранить
              </Button>
            ) : null}
          </form>
        </CardBody>
      </Card>

      {canManage ? (
        <Card padding="none" as="section">
          <CardHeader title="Лицензия" />
          <CardBody padding="sm">
            <form onSubmit={saveLicense} className="space-y-3">
              <p className="text-sm text-ink-2">
                {server.has_license ? 'Лицензия сохранена.' : 'Лицензия не задана.'} Содержимое не
                показывается: новый текст заменяет прежний.
              </p>
              <FieldRow label="License.cfg">
                <Textarea
                  rows={5}
                  value={license}
                  onChange={(event) => setLicense(event.target.value)}
                />
              </FieldRow>
              <Button type="submit" loading={action.busy}>
                Сохранить лицензию
              </Button>
            </form>
          </CardBody>
        </Card>
      ) : null}

      {canManage ? (
        <Card padding="none" as="section">
          <CardHeader title="Ключи и опасная зона" />
          <CardBody padding="sm">
            <div className="flex flex-wrap gap-2">
              <Button disabled={action.busy} onClick={() => setConfirm('bridge-token')}>
                Новый токен моста
              </Button>
              <Button disabled={action.busy} onClick={() => setConfirm('list-key')}>
                Новый ключ списков
              </Button>
              <Button
                variant="destructive"
                disabled={action.busy}
                onClick={() => setConfirm('delete')}
              >
                Удалить сервер
              </Button>
            </div>
          </CardBody>
        </Card>
      ) : null}

      {confirm ? (
        <AlertDialog
          open
          onClose={() => {
            if (!action.busy) {
              setConfirm(null);
            }
          }}
          title={confirmCopy[confirm].title}
          body={confirmCopy[confirm].body}
          confirmLabel={confirmCopy[confirm].label}
          busy={action.busy}
          challenge={
            confirm === 'delete'
              ? { expected: server.name, label: 'Название сервера', hint: server.name }
              : undefined
          }
          onConfirm={() => confirmed[confirm]()}
        />
      ) : null}
    </PageContainer>
  );
}
