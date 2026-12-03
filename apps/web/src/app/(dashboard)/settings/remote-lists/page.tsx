'use client';

import { useId, useState } from 'react';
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
  SkeletonTable,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  getAdminsCfg,
  REMOTE_LIST_FILES,
  type RemoteListFile,
  remoteListUrlTemplate,
  rotateListKey,
} from '@/lib/data/remote-lists';
import { listServerRefs } from '@/lib/data/servers';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { usePolledResource } from '@/lib/use-polled-resource';

const ERRORS: Record<string, string> = {
  not_found: 'Сервер не найден — возможно, его уже удалили.',
};

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => setCopied(true))
          .catch(() => setCopied(false));
      }}
    >
      {copied ? 'Скопировано' : 'Копировать'}
    </Button>
  );
}

/**
 * Remote lists of the game: the state of `Admins.cfg` per server (`servers:read`), the public list
 * links and rotation of the list key (`servers:manage`). Read-only otherwise: the lists are built by the panel.
 */
export default function RemoteListsPage() {
  const serversResource = usePolledResource('settings:remote-lists:servers', () =>
    listServerRefs(),
  );
  const [chosen, setChosen] = useState('');
  const servers = serversResource.data;
  const serverId = chosen || servers?.[0]?.id || null;
  const cfg = usePolledResource(serverId ? `settings:remote-lists:${serverId}` : null, (signal) =>
    getAdminsCfg(serverId ?? '', { signal }),
  );
  const held = useHolds('servers:manage');
  const [rejected, setRejected] = useState(false);
  const canRotate = held && !rejected;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const selectId = useId();
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  async function rotate() {
    if (!serverId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await rotateListKey(serverId);
      setNotice('Ключ обновлён: сервер получил новый и перезагрузил конфигурацию.');
    } catch (thrown) {
      const described = describeMutationError(thrown, ERRORS);
      if (described.rejected) setRejected(true);
      else setError(described.message);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
    await cfg.refresh();
  }

  const failure =
    serversResource.error && !servers
      ? classifyLoadFailure(serversResource.error)
      : cfg.error && !cfg.data
        ? classifyLoadFailure(cfg.error)
        : null;
  if (failure) {
    return (
      <PageContainer width="reading">
        <PageHeader title="Удалённые списки" />
        <LoadFailureState
          failure={failure}
          subject="удалённые списки"
          onRetry={() => {
            void serversResource.refresh();
            void cfg.refresh();
          }}
        />
      </PageContainer>
    );
  }

  const data = cfg.data;
  return (
    <PageContainer width="wide">
      <PageHeader
        title="Удалённые списки"
        subtitle="Списки админов и банов, которые игровой сервер скачивает с панели."
      />
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {error ? <InlineBanner tone="crit" title={error} /> : null}

      <FieldRow label="Сервер" htmlFor={selectId}>
        <Select
          id={selectId}
          value={serverId ?? ''}
          onChange={(event) => setChosen(event.target.value)}
        >
          {(servers ?? []).map((server) => (
            <option key={server.id} value={server.id}>
              {server.name}
            </option>
          ))}
        </Select>
      </FieldRow>
      {servers && servers.length === 0 ? (
        <InlineBanner
          tone="info"
          title="Серверов нет"
          description="Добавьте сервер, чтобы появились списки."
        />
      ) : null}

      <Card padding="none" as="section">
        <CardHeader title="Публичные ссылки" />
        <CardBody padding="sm">
          <p className="mb-3 text-sm text-ink-2">
            Ключ списка секретный: панель хранит только его хеш и не показывает его, а игровой
            сервер получает ключ при выпуске. Вместо {'{key}'} подставляется ключ сервера.
          </p>
          <ul className="space-y-2">
            {REMOTE_LIST_FILES.map((file: RemoteListFile) => {
              const url = remoteListUrlTemplate(origin, file);
              return (
                <li key={file} className="flex flex-wrap items-center gap-2">
                  <code className="break-all font-mono text-xs">{url}</code>
                  <CopyButton text={url} label={`Копировать ссылку ${file}`} />
                </li>
              );
            })}
          </ul>
          {canRotate && serverId ? (
            <div className="mt-4 space-y-2">
              <Button variant="destructive" onClick={() => setConfirming(true)}>
                Выпустить новый ключ
              </Button>
              <p className="text-sm text-ink-2">
                После смены ключа игровой сервер получает новый ключ автоматически и перезагружает
                конфигурацию; вручную обновлять его не нужно.
              </p>
            </div>
          ) : null}
        </CardBody>
      </Card>

      <Card padding="none" as="section">
        <CardHeader title="Admins.cfg" />
        <CardBody padding="sm">
          {!data ? (
            <SkeletonTable rows={4} cols={2} label="Загрузка списков" />
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={data.in_sync ? 'good' : 'warn'}>
                  {data.in_sync ? 'Файл актуален' : 'Файл отличается от ожидаемого'}
                </Badge>
                {data.drift ? <Badge tone="crit">Есть расхождения</Badge> : null}
              </div>
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-ink-2">Последняя запись файла</dt>
                  <dd>{data.synced_at ? <DateTime value={data.synced_at} /> : '—'}</dd>
                </div>
                <div>
                  <dt className="text-ink-2">Игра скачала admins.cfg</dt>
                  <dd>
                    {data.last_admins_fetch_at ? (
                      <DateTime value={data.last_admins_fetch_at} />
                    ) : (
                      'ещё не скачивала'
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-2">Игра скачала bans.cfg</dt>
                  <dd>
                    {data.last_bans_fetch_at ? (
                      <DateTime value={data.last_bans_fetch_at} />
                    ) : (
                      'ещё не скачивала'
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-2">SHA-256 блока</dt>
                  <dd className="break-all font-mono text-xs">{data.sha256}</dd>
                </div>
              </dl>
              {data.drift ? (
                <div>
                  <p className="mb-1 text-sm text-ink-2">Расхождения</p>
                  <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 font-mono text-xs">
                    {JSON.stringify(data.drift, null, 2)}
                  </pre>
                </div>
              ) : null}
              <div className="flex items-center gap-2">
                <span className="text-sm text-ink-2">Блок панели</span>
                <CopyButton text={data.block} label="Копировать блок" />
              </div>
              <pre className="max-h-96 overflow-auto rounded-md bg-surface-2 p-3 font-mono text-xs">
                {data.block || '(пусто)'}
              </pre>
            </div>
          )}
        </CardBody>
      </Card>

      <AlertDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Выпустить новый ключ списков"
        body="Старые ссылки на bans.cfg и admins.cfg сразу перестанут работать. Новый ключ получит игровой сервер, и его конфигурация перезагрузится; всё, что скачивает списки по старой ссылке, нужно обновить."
        confirmLabel="Выпустить ключ"
        tone="destructive"
        busy={busy}
        onConfirm={() => void rotate()}
      />
    </PageContainer>
  );
}
