'use client';
import { useRouter } from 'next/navigation';
import { use, useEffect, useMemo, useRef, useState } from 'react';
import { LogConsole } from '@/components/LogConsole';
import {
  Button,
  ButtonLink,
  Card,
  CardHeader,
  FieldRow,
  GroupedList,
  GroupedRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  StatTile,
  TextInput,
} from '@/components/ui';
import { apiFetch, apiResult, describeHttpError } from '@/lib/api';
import { useDetailCrumb } from '@/lib/detail-crumb';
import { useMe } from '@/lib/me-context';
import { parseWholeNumber } from '../../../form-numbers';
import { serverErrorMessage } from '../../../server-errors';

interface ArchiveDetail {
  server: {
    id: string;
    display_name: string;
    slug: string;
  };
  /** Порты архивного сервера; `null`, если от него не осталось настроек. */
  settings?: {
    game_port: number;
    query_port: number;
    beacon_port: number;
    rcon_port: number;
  } | null;
}

/** Порты, которые можно переопределить при восстановлении: ключ тела запроса и подпись поля. */
const PORT_FIELDS = [
  ['game_port', 'Игровой порт (UDP)'],
  ['query_port', 'Порт запросов (UDP)'],
  ['beacon_port', 'Порт beacon (UDP)'],
  ['rcon_port', 'RCON (TCP)'],
] as const;

type PortKey = (typeof PORT_FIELDS)[number][0];
type PortDraft = Record<PortKey, string>;

const NO_PORTS: PortDraft = { game_port: '', query_port: '', beacon_port: '', rcon_port: '' };

const RESTORE_STEPS = ['Параметры', 'Создание', 'Установка', 'Конфиги', 'Запуск'] as const;

interface RestoreResponse {
  id: string;
  archive_id: string;
  slug: string;
  display_name: string;
  status: string;
}

interface RestoreConfigsResponse {
  ok: boolean;
  files_restored: number;
  files_skipped: number;
  files_missing: number;
  errors: Array<{ filename: string; error: string }>;
}

interface InstallProgressLine {
  ts: string;
  step: string;
  stream?: 'stdout' | 'stderr';
  message: string;
}

/** Шаг после создания сервера, который можно повторить из стадии ошибки. */
type RetryStep = 'install' | 'restore-configs' | 'restart';

/** Права, без которых мастер не дойдёт до конца: создание и установка, наложение конфигов, перезапуск. */
const REQUIRED_PERMISSIONS = ['server:install', 'config:edit', 'server:restart'] as const;

type WizardStage =
  | 'form'
  | 'creating'
  | 'installing'
  | 'restoring-configs'
  | 'configs-restored'
  | 'starting'
  | 'done'
  | 'error';

/** Заголовок страницы для каждого шага мастера, кроме формы. */
/** Slug-limit of the server-create schema; the default `<slug>-restored` must fit it. */
const MAX_SLUG_LENGTH = 64;

const STAGE_TITLE: Record<Exclude<WizardStage, 'form'>, string> = {
  creating: 'Создаём сервер…',
  installing: 'Установка…',
  'restoring-configs': 'Накладываем бэкап конфигов…',
  'configs-restored': 'Конфиги восстановлены',
  starting: 'Запуск сервера…',
  done: 'Готово',
  error: 'Ошибка восстановления',
};

function restoreStepIndex(stage: WizardStage, retryStep: RetryStep | null): number {
  switch (stage) {
    case 'form':
      return 0;
    case 'creating':
      return 1;
    case 'installing':
      return 2;
    case 'restoring-configs':
    case 'configs-restored':
      return 3;
    case 'starting':
      return 4;
    case 'done':
      return RESTORE_STEPS.length;
    case 'error':
      if (retryStep === 'install') return 2;
      if (retryStep === 'restore-configs') return 3;
      if (retryStep === 'restart') return 4;
      return 1;
    default:
      return 0;
  }
}

export default function RestoreWizardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [archive, setArchive] = useState<ArchiveDetail | null>(null);
  // Крошка «Серверы / Архив / <имя сервера>»; что это восстановление — в заголовке (ревью П6 W7).
  useDetailCrumb(`/servers/archive/${id}/restore`, archive?.server.display_name);
  const [stage, setStage] = useState<WizardStage>('form');
  const [slug, setSlug] = useState('');
  const [displayName, setDisplayName] = useState('');
  // Raw strings: an emptied field must be reported, not sent as port 0.
  const [ports, setPorts] = useState<PortDraft>(NO_PORTS);
  const [error, setError] = useState<string | null>(null);
  const [newServerId, setNewServerId] = useState<string | null>(null);
  const [lines, setLines] = useState<InstallProgressLine[]>([]);
  const [restoreSummary, setRestoreSummary] = useState<RestoreConfigsResponse | null>(null);
  const [retryStep, setRetryStep] = useState<RetryStep | null>(null);
  // Pre-check of the rights the wizard needs, so it is not started only to
  // fail halfway (config:edit is a separate right from server:install). A
  // failed /me read does not block the form: the API enforces rights anyway.
  const { me } = useMe();
  const missingPermissions = useMemo(
    () =>
      me && Array.isArray(me.permissions)
        ? REQUIRED_PERMISSIONS.filter((key) => !me.permissions.includes(key))
        : [],
    [me],
  );
  const wsRef = useRef<WebSocket | null>(null);
  const stepIndex = restoreStepIndex(stage, retryStep);
  const backHref = `/servers/archive/${id}`;

  useEffect(() => {
    return () => {
      wsRef.current?.close();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const j = await apiFetch<ArchiveDetail>(`/api/v1/servers/archive/${id}`);
        if (cancelled) return;
        setArchive(j);
        setSlug(`${j.server.slug}-restored`.slice(0, MAX_SLUG_LENGTH));
        setDisplayName(`${j.server.display_name} (restored)`);
        if (j.settings) {
          setPorts({
            game_port: String(j.settings.game_port),
            query_port: String(j.settings.query_port),
            beacon_port: String(j.settings.beacon_port),
            rcon_port: String(j.settings.rcon_port),
          });
        }
      } catch (e) {
        if (!cancelled) setError(describeHttpError(e));
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await restoreFromArchive();
    } catch (err) {
      setError(`Сбой сети или ответа API: ${describeHttpError(err)}`);
      setStage('error');
    }
  }

  async function restoreFromArchive() {
    setError(null);
    const portOverrides: Partial<Record<PortKey, number>> = {};
    if (archive?.settings) {
      for (const [key, label] of PORT_FIELDS) {
        const parsed = parseWholeNumber(ports[key], label, 1024, 65_535);
        if (!parsed.ok) {
          setError(parsed.message);
          return;
        }
        portOverrides[key] = parsed.value;
      }
    }
    setStage('creating');

    const restoreRes = await apiResult<RestoreResponse>(`/api/v1/servers/archive/${id}/restore`, {
      method: 'POST',
      json: { slug, display_name: displayName, ...portOverrides },
    });
    if (!restoreRes.ok && restoreRes.error.status === 409) {
      const body = restoreRes.error.jsonBody<{ error?: string }>() ?? {};
      setError(
        body.error === 'slug_in_use'
          ? 'Этот идентификатор уже занят активным сервером'
          : body.error === 'external_server'
            ? 'Это внешний сервер: он подключается заново через «Подключить существующий», а не восстанавливается из архива.'
            : body.error === 'archive_settings_missing'
              ? 'В архиве нет настроек сервера — восстановление невозможно.'
              : (serverErrorMessage(body.error) ??
                'Не удалось создать сервер из архива: конфликт с существующим сервером.'),
      );
      setStage('form');
      return;
    }
    if (!restoreRes.ok && restoreRes.error.status === 400) {
      setError('Сервер не создан: проверьте идентификатор и отображаемое имя');
      setStage('form');
      return;
    }
    if (!restoreRes.ok) {
      setError(`Не удалось создать сервер из архива (HTTP ${restoreRes.error.status})`);
      setStage('error');
      return;
    }
    setNewServerId(restoreRes.data.id);
    await installServer(restoreRes.data.id);
  }

  async function installServer(serverId: string) {
    setError(null);
    setRetryStep('install');
    setStage('installing');
    const installRes = await apiResult<unknown>(`/api/v1/servers/${serverId}/install`, {
      method: 'POST',
      json: {},
      discardBody: true,
    });
    if (!installRes.ok) {
      setError(`Не удалось запустить установку (HTTP ${installRes.error.status})`);
      setStage('error');
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(
      `${proto}://${window.location.host}/api/v1/servers/${serverId}/install/ws`,
    );
    wsRef.current = ws;
    let done = false;
    ws.onmessage = (ev) => {
      try {
        const frame = JSON.parse(ev.data as string) as Partial<InstallProgressLine> & {
          done?: boolean;
          final?: string;
          error?: string;
        };
        if (frame.error) {
          done = true;
          setError(String(frame.error));
          setStage('error');
          ws.close();
          return;
        }
        if (frame.done) {
          done = true;
          ws.close();
          if (frame.final === 'done') {
            void overlayConfigs(serverId);
          } else {
            setError('Установка завершилась с ошибкой');
            setStage('error');
          }
          return;
        }
        if (frame.step && frame.message && frame.ts) {
          setLines((prev) => [...prev, frame as InstallProgressLine]);
        }
      } catch {
        // ignore
      }
    };
    ws.onerror = () => {
      setError('Потеряно соединение с API во время установки');
      setStage('error');
    };
    // A close without a prior `done`/`error` frame (dropped connection, or a replayed terminal
    // snapshot) must not leave the wizard stuck on "Установка…".
    ws.onclose = () => {
      if (done) return;
      setError('Соединение с установкой закрылось раньше отчёта о завершении');
      setStage('error');
    };
  }

  async function overlayConfigs(targetId: string) {
    setError(null);
    setRetryStep('restore-configs');
    setStage('restoring-configs');
    try {
      const r = await apiResult<RestoreConfigsResponse>(
        `/api/v1/servers/${targetId}/restore-configs`,
        { method: 'POST', json: { from_archive_id: id } },
      );
      if (!r.ok) {
        setError(`Не удалось наложить бэкап конфигов (HTTP ${r.error.status})`);
        setStage('error');
        return;
      }
      setRestoreSummary(r.data);
      setStage('configs-restored');
    } catch (err) {
      setError(`Не удалось наложить бэкап конфигов: ${describeHttpError(err)}`);
      setStage('error');
    }
  }

  async function startServer() {
    if (!newServerId) return;
    setError(null);
    setRetryStep('restart');
    setStage('starting');
    // /restart, not /start: install() already starts the container and overlayConfigs() has since
    // written the archived Server.cfg/Admins.cfg over it; only a restart picks those up.
    const r = await apiResult<unknown>(`/api/v1/servers/${newServerId}/restart`, {
      method: 'POST',
      json: {},
      discardBody: true,
    });
    if (!r.ok) {
      setError(`Не удалось перезапустить сервер (HTTP ${r.error.status})`);
      setStage('error');
      return;
    }
    setStage('done');
    router.push(`/servers/${newServerId}`);
  }

  function retryFailedStep() {
    if (!newServerId || !retryStep) return;
    if (retryStep === 'install') void installServer(newServerId);
    else if (retryStep === 'restore-configs') void overlayConfigs(newServerId);
    else void startServer();
  }

  if (!archive) {
    return (
      <PageContainer width="wide">
        <PageHeader
          title="Восстановление сервера из архива"
          backHref={backHref}
          backLabel="К записи архива"
        />
        {error ? (
          <InlineBanner tone="crit" title="Не удалось получить запись архива" description={error} />
        ) : (
          <Skeleton variant="card" label="Загружается запись архива" />
        )}
      </PageContainer>
    );
  }

  if (stage === 'form') {
    return (
      <PageContainer width="wide">
        <PageHeader
          title="Восстановление сервера из архива"
          backHref={backHref}
          backLabel="К записи архива"
          subtitle={`Источник: ${archive.server.display_name} · ${archive.server.slug}`}
          actions={
            <ButtonLink href={`/servers/archive/${id}`} variant="plain" size="sm">
              Карточка архива
            </ButtonLink>
          }
        />

        <RestoreWizardTrack current={stepIndex} />

        {error && <InlineBanner tone="crit" title="Восстановление не начато" description={error} />}
        {missingPermissions.length > 0 && (
          <InlineBanner
            tone="warn"
            title="Недостаточно прав для восстановления"
            description={`Нужны права: ${REQUIRED_PERMISSIONS.join(', ')}. Не хватает: ${missingPermissions.join(', ')}.`}
          />
        )}

        <InlineBanner
          tone="info"
          title="Пять шагов до работающего сервера"
          description="Создание записи, установка контейнера, наложение бэкапа конфигов и перезапуск. Параметры ниже можно изменить до старта."
        />

        {archive.settings ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile size="sm" label="Источник" value={archive.server.slug} tone="neutral" />
            <StatTile size="sm" label="Game" value={archive.settings.game_port} tone="accent" />
            <StatTile size="sm" label="Query" value={archive.settings.query_port} tone="neutral" />
            <StatTile size="sm" label="RCON" value={archive.settings.rcon_port} tone="neutral" />
          </div>
        ) : null}

        <div className="grid gap-4 lg:grid-cols-3">
          <Card as="section" className="lg:col-span-2">
            <CardHeader title="Параметры нового сервера" />
            <form onSubmit={submit} className="space-y-4 px-4 pb-4">
              <FieldRow label="Идентификатор нового сервера" required>
                <TextInput
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  pattern="^[a-z0-9][a-z0-9-]{0,63}$"
                  required
                />
              </FieldRow>
              <FieldRow label="Отображаемое имя" required>
                <TextInput
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                />
              </FieldRow>
              {archive.settings ? (
                <div className="grid grid-cols-2 gap-4">
                  {PORT_FIELDS.map(([key, label]) => (
                    <FieldRow
                      key={key}
                      label={label}
                      hint={
                        key === 'game_port'
                          ? 'Порты взяты из архива; измените те, что уже заняты другим сервером.'
                          : undefined
                      }
                    >
                      <TextInput
                        type="number"
                        value={ports[key]}
                        onChange={(e) => setPorts({ ...ports, [key]: e.target.value })}
                      />
                    </FieldRow>
                  ))}
                </div>
              ) : null}
              <div className="flex justify-end border-t border-line pt-4">
                <Button type="submit" variant="primary" disabled={missingPermissions.length > 0}>
                  Создать новый сервер из бэкапа
                </Button>
              </div>
            </form>
          </Card>

          <Card as="section" className="h-fit">
            <CardHeader title="Что произойдёт" />
            <ol className="list-decimal space-y-2 px-4 pb-4 pl-7 text-sm text-ink-2">
              <li>Панель создаёт запись сервера со статусом «ожидает».</li>
              <li>Ставит игру и контейнер.</li>
              <li>Накладывает конфиги из архива (кроме License.cfg и Rcon.cfg).</li>
              <li>Перезапускает сервер.</li>
            </ol>
          </Card>
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title={STAGE_TITLE[stage]}
        backHref={backHref}
        backLabel="К записи архива"
        subtitle={`Шаг ${Math.min(stepIndex + 1, RESTORE_STEPS.length)} из ${RESTORE_STEPS.length}`}
        meta={
          newServerId ? (
            <span className="font-mono">ID нового сервера: {newServerId}</span>
          ) : undefined
        }
      />

      <RestoreWizardTrack current={stepIndex} />

      {error && <InlineBanner tone="crit" title="Ошибка восстановления" description={error} />}

      {stage === 'installing' || lines.length > 0 ? (
        <Card padding="none" as="section">
          <CardHeader title="Ход установки" count={lines.length > 0 ? lines.length : undefined} />
          <div className="px-4 pb-4">
            <LogConsole
              lines={lines}
              height="20rem"
              live={stage === 'installing'}
              showStep
              emptyText="Ожидание первого сообщения…"
            />
          </div>
        </Card>
      ) : null}

      {restoreSummary ? (
        <>
          <div className="grid grid-cols-3 gap-3">
            <StatTile
              size="sm"
              label="Восстановлено"
              value={restoreSummary.files_restored}
              tone="good"
            />
            <StatTile
              size="sm"
              label="Пропущено"
              value={restoreSummary.files_skipped}
              tone="warn"
            />
            <StatTile
              size="sm"
              label="Не в бэкапе"
              value={restoreSummary.files_missing}
              tone="neutral"
            />
          </div>
          <GroupedList title="Итог наложения конфигов">
            <GroupedRow
              label="Восстановлено файлов"
              control={
                <span className="tabular-nums text-xs">{restoreSummary.files_restored}</span>
              }
            />
            <GroupedRow
              label="Пропущено"
              description="Например, Rcon.cfg — он собирается заново."
              control={<span className="tabular-nums text-xs">{restoreSummary.files_skipped}</span>}
            />
            {restoreSummary.files_missing ? (
              <GroupedRow
                label="Не найдено в бэкапе"
                control={
                  <span className="tabular-nums text-xs">{restoreSummary.files_missing}</span>
                }
              />
            ) : null}
          </GroupedList>
        </>
      ) : null}

      {restoreSummary && restoreSummary.errors.length > 0 ? (
        <InlineBanner
          tone="warn"
          title="Часть файлов не восстановилась"
          description={
            <ul>
              {restoreSummary.errors.map((er) => (
                <li key={er.filename}>
                  {er.filename}: {er.error}
                </li>
              ))}
            </ul>
          }
        />
      ) : null}

      {stage === 'error' && newServerId ? (
        <div className="flex justify-end gap-2">
          <Button onClick={() => router.push(`/servers/${newServerId}`)}>Открыть сервер</Button>
          <Button variant="primary" onClick={retryFailedStep}>
            Повторить шаг
          </Button>
        </div>
      ) : null}
      {stage === 'configs-restored' && newServerId ? (
        <div className="flex justify-end gap-2">
          <Button onClick={() => router.push(`/servers/${newServerId}`)}>Открыть сервер</Button>
          <Button variant="primary" onClick={startServer}>
            Запустить сервер
          </Button>
        </div>
      ) : null}
    </PageContainer>
  );
}

/** Полоса шагов мастера восстановления — только отображение, без возврата к форме. */
function RestoreWizardTrack({ current }: { current: number }) {
  const max = RESTORE_STEPS.length;
  const progress = Math.min(100, Math.max(0, ((current + 1) / max) * 100));
  return (
    <nav aria-label="Шаги восстановления" className="space-y-2">
      <ol className="grid grid-cols-5 gap-1">
        {RESTORE_STEPS.map((label, index) => {
          const done = index < current;
          const active = index === current;
          const circle = active
            ? 'bg-accent text-bg'
            : done
              ? 'border border-good text-good'
              : 'border border-line text-ink-4';
          return (
            <li key={label}>
              <div
                className="flex w-full flex-col items-center gap-1 rounded-ctl py-1"
                aria-current={active ? 'step' : undefined}
              >
                <span
                  className={`grid size-6 place-items-center rounded-full text-2xs font-medium ${circle}`}
                >
                  {index + 1}
                </span>
                <span
                  className={`text-center text-2xs ${active ? 'font-medium text-ink' : 'text-ink-3'}`}
                >
                  {label}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      <div
        className="h-1 overflow-hidden rounded-full bg-line"
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={max}
        aria-valuenow={Math.min(current + 1, max)}
        aria-label="Прогресс восстановления"
      >
        <div
          className="h-full bg-accent transition-[width] duration-200"
          style={{ width: `${progress}%` }}
        />
      </div>
    </nav>
  );
}
