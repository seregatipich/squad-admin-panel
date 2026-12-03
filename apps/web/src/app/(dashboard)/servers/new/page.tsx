'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import {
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
  Switch,
  Textarea,
  TextInput,
} from '@/components/ui';
import {
  adoptServer,
  type Build,
  checkBuilds,
  createServer,
  listBuilds,
  type ServerCreated,
} from '@/lib/data/server-create';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  type AdoptForm,
  adoptBody,
  CREATE_ERRORS,
  type CreateForm,
  createBody,
  EMPTY_ADOPT,
  EMPTY_CREATE,
} from './helpers';

const BUILDS_LIMIT = 20;
const BUILDS_POLL_MS = 15_000;

function buildLabel(build: Build): string {
  const size =
    build.size_bytes === null ? '' : `, ${(build.size_bytes / 1_073_741_824).toFixed(1)} ГБ`;
  return `${build.build_id} · ${build.branch}${size}`;
}

const BUILD_STATE: Record<string, { label: string; tone: 'good' | 'warn' | 'crit' | 'neutral' }> = {
  ready: { label: 'готова', tone: 'good' },
  downloading: { label: 'скачивается', tone: 'warn' },
  failed: { label: 'ошибка', tone: 'crit' },
  deleted: { label: 'удалена', tone: 'neutral' },
};

/**
 * New server: create from a downloaded build (`POST /servers`), adopt a directory placed in `adopt/`
 * (`POST /servers/adopt`), or look for newer builds (`POST /builds/check`). Needs `servers:manage`.
 */
export default function NewServerPage() {
  const router = useRouter();
  const manage = useHolds('servers:manage');
  const builds = usePolledResource('builds', (signal) => listBuilds(BUILDS_LIMIT, { signal }), {
    intervalMs: BUILDS_POLL_MS,
  });
  const [rejected, setRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [create, setCreate] = useState<CreateForm>(EMPTY_CREATE);
  const [adopt, setAdopt] = useState<AdoptForm>(EMPTY_ADOPT);
  const id = useId();
  const canManage = manage && !rejected;
  const ready = (builds.data ?? []).filter((build) => build.state === 'ready');

  async function run<T>(call: () => Promise<T>, done?: string): Promise<{ value: T } | null> {
    setBusy(true);
    setError(null);
    setNotice(null);
    let value: T;
    try {
      value = await call();
    } catch (thrown) {
      const described = describeMutationError(thrown, CREATE_ERRORS);
      if (described.rejected) setRejected(true);
      setError(described.message);
      return null;
    } finally {
      setBusy(false);
    }
    if (done) setNotice(done);
    return { value };
  }

  /** The new server is in `creating`; its page follows the job. */
  function open(created: ServerCreated) {
    router.push(`/servers/${created.server.id}`);
  }

  async function submitCreate(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = createBody(create);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    const created = await run(() => createServer(checked.body));
    if (created) open(created.value);
  }

  async function submitAdopt(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = adoptBody(adopt);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    const created = await run(() => adoptServer(checked.body));
    if (created) open(created.value);
  }

  async function check() {
    if (
      await run(
        () => checkBuilds(),
        'Проверка сборок запущена: новые сборки появятся в списке ниже.',
      )
    ) {
      await builds.refresh();
    }
  }

  if (!manage) {
    return (
      <PageContainer width="reading">
        <PageHeader title="Новый сервер" />
        <InlineBanner
          tone="info"
          title="Недостаточно прав"
          description="Создавать и принимать серверы может только оператор с правом servers:manage."
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="reading">
      <PageHeader title="Новый сервер" />
      {error ? <InlineBanner tone="crit" title={error} /> : null}
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {rejected ? <InlineBanner tone="crit" title="Недостаточно прав для этого действия." /> : null}

      <Card padding="none" as="section">
        <CardHeader
          title="Сборки"
          count={builds.data?.length}
          actions={
            <Button size="sm" disabled={!canManage || busy} onClick={() => void check()}>
              Проверить сборки
            </Button>
          }
        />
        <CardBody padding="sm">
          {builds.data && builds.data.length === 0 ? (
            <p className="text-sm text-ink-2">
              Сборок пока нет. Запустите проверку: панель скачает последнюю сборку из Steam.
            </p>
          ) : null}
          <ul className="divide-y divide-line">
            {(builds.data ?? []).map((build) => {
              const state = BUILD_STATE[build.state] ?? {
                label: build.state,
                tone: 'neutral' as const,
              };
              return (
                <li key={build.build_id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <span className="font-mono text-ink">{build.build_id}</span>
                  <span className="text-ink-3">{build.branch}</span>
                  <Badge tone={state.tone}>{state.label}</Badge>
                  <span className="text-ink-3">
                    <DateTime value={build.ready_at ?? build.created_at} />
                  </span>
                </li>
              );
            })}
          </ul>
        </CardBody>
      </Card>

      <Card padding="none" as="section">
        <CardHeader title="Создать сервер" />
        <CardBody padding="sm">
          <form onSubmit={submitCreate} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FieldRow label="Название">
                <TextInput
                  value={create.name}
                  onChange={(event) => setCreate({ ...create, name: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Слот" hint="1–10; пусто — первый свободный.">
                <TextInput
                  inputMode="numeric"
                  value={create.slot}
                  onChange={(event) => setCreate({ ...create, slot: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Сборка" htmlFor={`${id}-build`}>
                <Select
                  id={`${id}-build`}
                  value={create.buildId}
                  onChange={(event) => setCreate({ ...create, buildId: event.target.value })}
                >
                  <option value="">Новейшая готовая</option>
                  {ready.map((build) => (
                    <option key={build.build_id} value={build.build_id}>
                      {buildLabel(build)}
                    </option>
                  ))}
                </Select>
              </FieldRow>
              <FieldRow label="CPU (AllowedCPUs)" hint="Например 0-3,8; пусто — без ограничения.">
                <TextInput
                  value={create.allowedCpus}
                  onChange={(event) => setCreate({ ...create, allowedCpus: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Память, МиБ" hint="Пусто — 8192.">
                <TextInput
                  inputMode="numeric"
                  value={create.memoryMaxMb}
                  onChange={(event) => setCreate({ ...create, memoryMaxMb: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Порог сидинга" hint="Пусто — 40.">
                <TextInput
                  inputMode="numeric"
                  value={create.seedLiveAt}
                  onChange={(event) => setCreate({ ...create, seedLiveAt: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Гистерезис" hint="Пусто — 5.">
                <TextInput
                  inputMode="numeric"
                  value={create.seedHysteresis}
                  onChange={(event) => setCreate({ ...create, seedHysteresis: event.target.value })}
                />
              </FieldRow>
            </div>
            <FieldRow
              label="Параметры запуска"
              hint="По одному на строку: -Ключ или -Ключ=Значение."
            >
              <Textarea
                rows={3}
                value={create.extraArgs}
                onChange={(event) => setCreate({ ...create, extraArgs: event.target.value })}
              />
            </FieldRow>
            <Button type="submit" variant="primary" disabled={!canManage || busy}>
              Создать сервер
            </Button>
          </form>
        </CardBody>
      </Card>

      <Card padding="none" as="section">
        <CardHeader title="Принять существующий каталог" />
        <CardBody padding="sm">
          <form onSubmit={submitAdopt} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FieldRow
                label="Каталог в adopt/"
                hint="Имя папки: буквы, цифры, точка, дефис, подчёркивание."
              >
                <TextInput
                  value={adopt.dir}
                  onChange={(event) => setAdopt({ ...adopt, dir: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Название сервера">
                <TextInput
                  value={adopt.name}
                  onChange={(event) => setAdopt({ ...adopt, name: event.target.value })}
                />
              </FieldRow>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                checked={adopt.keepPorts}
                onChange={() => setAdopt({ ...adopt, keepPorts: !adopt.keepPorts })}
                label="Сохранить прежние порты"
              />
              <span className="text-sm text-ink-2">
                Сохранить прежние порты (иначе — порты слота)
              </span>
            </div>
            {adopt.keepPorts ? (
              <div className="grid gap-3 sm:grid-cols-4">
                {(
                  [
                    ['game', 'Игра'],
                    ['query', 'Запросы'],
                    ['beacon', 'Beacon'],
                    ['rcon', 'RCON'],
                  ] as const
                ).map(([key, label]) => (
                  <FieldRow key={key} label={label}>
                    <TextInput
                      inputMode="numeric"
                      value={adopt[key]}
                      onChange={(event) => setAdopt({ ...adopt, [key]: event.target.value })}
                    />
                  </FieldRow>
                ))}
              </div>
            ) : null}
            <FieldRow
              label="Параметры запуска"
              hint="Сохраняются при приёме: -Ключ=Значение по строкам."
            >
              <Textarea
                rows={2}
                value={adopt.extraArgs}
                onChange={(event) => setAdopt({ ...adopt, extraArgs: event.target.value })}
              />
            </FieldRow>
            <Button type="submit" variant="primary" disabled={!canManage || busy}>
              Принять сервер
            </Button>
          </form>
        </CardBody>
      </Card>
    </PageContainer>
  );
}
