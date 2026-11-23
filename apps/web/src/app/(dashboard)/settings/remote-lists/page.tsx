'use client';

import { useId, useState } from 'react';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import { ListCard, ResponsiveList, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardHeader,
  DateTime,
  EmptyState,
  FieldRow,
  InlineBanner,
  Modal,
  PageHeader,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { apiFetch, apiSend } from '@/lib/api';
import { formatDateOrDash } from '@/lib/format';
import type { ServerOption } from '@/lib/list-filters';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';

const TOKENS_PATH = '/api/v1/remote-lists/tokens';
const NO_SERVERS: ServerOption[] = [];
/** Значение пункта «Все серверы» в списке серверов формы: токен без привязки. */
const ALL_SERVERS = '';
const POLL_MS = 30_000;

type RemoteListKind = 'admins' | 'bans';

/** A token as `GET /api/v1/remote-lists/tokens` lists it: never the secret itself. */
interface RemoteListToken {
  id: string;
  kind: RemoteListKind;
  label: string;
  /** Сервер, к которому привязан токен; `null` — общий токен без привязки. */
  server_id: string | null;
  server_name: string | null;
  created_at: string;
  last_fetched_at: string | null;
  revoked_at: string | null;
}

/** The answer of `POST /api/v1/remote-lists/tokens`, the only one that carries the secret URL. */
interface CreatedRemoteListToken {
  id: string;
  kind: RemoteListKind;
  label: string;
  server_id: string | null;
  token: string;
  url: string;
}

/** Name of the list and the Squad config file the URL goes into. */
const KIND_INFO: Record<RemoteListKind, { label: string; configFile: string }> = {
  admins: { label: 'Админы', configFile: 'RemoteAdminListHosts.cfg' },
  bans: { label: 'Баны', configFile: 'RemoteBanListHosts.cfg' },
};

function parseTokens(body: unknown): RemoteListToken[] | null {
  if (typeof body !== 'object' || body === null) return null;
  const { tokens } = body as { tokens?: unknown };
  return Array.isArray(tokens) ? (tokens as RemoteListToken[]) : null;
}

/**
 * Tokens of the remote admin and ban lists: the URLs a Squad server pulls from the panel instead of
 * reading `Admins.cfg` / `Bans.cfg` (see docs/operations/remote-lists.md).
 *
 * Needs `config:edit`, the right every route under `/api/v1/remote-lists/tokens` checks. The full URL
 * is returned once, by the create call; the page keeps it in memory until the operator dismisses it.
 */
export default function RemoteListsPage() {
  const { me } = useMe();
  const canEdit = hasPermission(me, 'config:edit');
  const list = useApiResource<RemoteListToken[]>(TOKENS_PATH, {
    parse: parseTokens,
    intervalMs: POLL_MS,
    enabled: canEdit,
  });
  const serversList = useApiResource<{ items: ServerOption[] }>('/api/v1/servers', {
    enabled: canEdit,
  });
  const servers = serversList.data?.items ?? NO_SERVERS;
  const [kind, setKind] = useState<RemoteListKind>('admins');
  const [serverId, setServerId] = useState(ALL_SERVERS);
  const [label, setLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const createFormId = useId();
  const [created, setCreated] = useState<CreatedRemoteListToken | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<RemoteListToken | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const kindId = useId();
  const labelId = useId();
  const serverSelectId = useId();

  const tokens = list.data ?? [];

  async function createToken(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setMsg({ kind: 'err', text: 'Укажите подпись: по ней токен узнают в списке.' });
      return;
    }
    setCreating(true);
    setMsg(null);
    try {
      const response = await apiFetch<CreatedRemoteListToken>(TOKENS_PATH, {
        method: 'POST',
        json: {
          kind,
          label: trimmedLabel,
          ...(serverId === ALL_SERVERS ? {} : { server_id: serverId }),
        },
      });
      setCreated(response);
      setLabel('');
      void list.refresh();
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setCreating(false);
    }
  }

  async function revokeToken(token: RemoteListToken) {
    setRevoking(true);
    setMsg(null);
    try {
      await apiSend(`${TOKENS_PATH}/${token.id}`, { method: 'DELETE' });
      setMsg({ kind: 'ok', text: `Токен «${token.label}» отозван.` });
      void list.refresh();
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setRevoking(false);
      setPendingRevoke(null);
    }
  }

  async function copyUrl() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setMsg({ kind: 'ok', text: 'Ссылка скопирована в буфер обмена.' });
    } catch {
      setMsg({
        kind: 'err',
        text: 'Не удалось скопировать: браузер не дал доступ к буферу обмена. Выделите ссылку и скопируйте вручную.',
      });
    }
  }

  const msgBanner = msg ? (
    <InlineBanner
      tone={msg.kind === 'ok' ? 'good' : 'crit'}
      title={msg.kind === 'ok' ? msg.text : 'Не удалось выполнить запрос'}
      description={msg.kind === 'ok' ? undefined : msg.text}
      onDismiss={() => setMsg(null)}
      dismissLabel="Скрыть сообщение"
    />
  ) : null;
  /** Одноразовая ссылка: в диалоге, пока он открыт, иначе — над списком. */
  const createdBanner = created ? (
    <InlineBanner
      tone="warn"
      title="Скопируйте ссылку сейчас: повторно она не показывается"
      description={
        <div className="space-y-2">
          <p>
            В панели хранится только хеш токена, восстановить ссылку нельзя. Добавьте её отдельной
            строкой в <span className="font-mono">{KIND_INFO[created.kind].configFile}</span>{' '}
            сервера. Ссылка работает как пароль к списку: не публикуйте её. Если она утекла,
            отзовите токен и создайте новый.
          </p>
          <code className="block break-all rounded-ctl bg-raised px-2.5 py-2 font-mono text-xs text-ink">
            {created.url}
          </code>
          <Button size="sm" onClick={() => void copyUrl()}>
            Скопировать ссылку
          </Button>
        </div>
      }
      onDismiss={() => setCreated(null)}
      dismissLabel="Скрыть ссылку"
    />
  ) : null;

  function openCreate() {
    setMsg(null);
    setCreateOpen(true);
  }

  return (
    <>
      <PageHeader
        title="Списки для серверов"
        subtitle={
          <span title="Один токен открывает один список; заведите по токену на сервер, чтобы отзывать их по отдельности. Токен, привязанный к серверу, отдаёт только баны, выданные на этом сервере, а по его последнему запросу видно, что сервер действительно скачивает список (список админов общий для панели: привязка лишь запоминает, какой сервер его скачивает). Токен без привязки отдаёт баны всех серверов.">
            Сервер сам скачивает списки админов и банов по ссылке с токеном — панель не пишет
            Admins.cfg и Bans.cfg.
          </span>
        }
        actions={
          me !== null && canEdit ? (
            <Button variant="primary" onClick={openCreate}>
              Новая ссылка
            </Button>
          ) : undefined
        }
      />

      {me !== null && !canEdit ? (
        <EmptyState
          title="Нет доступа"
          description="Токены списков доступны пользователям с разрешением config:edit."
        />
      ) : (
        <>
          {createOpen ? null : msgBanner}

          {list.errorMessage ? (
            <RequestErrorBanner message={list.errorMessage} onRetry={() => void list.refresh()} />
          ) : null}

          {createOpen ? null : createdBanner}

          <Card padding="none">
            <CardHeader
              title="Существующие"
              count={tokens.length > 0 ? tokens.length : undefined}
            />
            {me === null || list.loading ? (
              <div className="p-3">
                <SkeletonTable rows={3} cols={7} label="Загрузка списка токенов" />
              </div>
            ) : tokens.length === 0 ? (
              <EmptyState
                title="Токенов пока нет"
                description="Создайте ссылку кнопкой «Новая ссылка» и вставьте её в конфиг сервера."
              />
            ) : (
              // На телефоне — карточки (§1.3, ревью П5 W6): список, подпись, сервер и статус сразу
              // видны, «Отозвать…» — красным пунктом в «⋯».
              <ResponsiveList
                label="Токены списков"
                framed={false}
                items={tokens}
                getKey={(token) => token.id}
                renderCard={(token) => (
                  <ListCard
                    title={token.label}
                    status={
                      token.revoked_at ? (
                        <Badge tone="crit" size="sm">
                          отозван
                        </Badge>
                      ) : (
                        <Badge tone="good" size="sm">
                          активен
                        </Badge>
                      )
                    }
                    subtitle={
                      <span className="text-xs text-ink-3">
                        {`${KIND_INFO[token.kind].label} · ${
                          token.server_id ? (token.server_name ?? token.server_id) : 'все серверы'
                        }`}
                      </span>
                    }
                    meta={
                      <span>{`запрос: ${formatDateOrDash(token.last_fetched_at, 'не запрашивался')}`}</span>
                    }
                    actions={
                      token.revoked_at ? undefined : (
                        <RowActions
                          label={`Действия: ${token.label}`}
                          title={token.label}
                          cancelLabel="Отмена"
                          actions={[
                            {
                              label: 'Отозвать…',
                              destructive: true,
                              onSelect: () => setPendingRevoke(token),
                            },
                          ]}
                        />
                      )
                    }
                  />
                )}
                table={
                  <Table ariaLabel="Токены списков">
                    <TableHead>
                      <tr>
                        <Th>Список</Th>
                        <Th>Подпись</Th>
                        <Th>Сервер</Th>
                        <Th>Создан</Th>
                        <Th>Последний запрос</Th>
                        <Th>Статус</Th>
                        <Th align="right" width="8rem">
                          Действие
                        </Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {tokens.map((token) => (
                        <TableRow key={token.id} interactive>
                          <Td>
                            <Badge size="sm">{KIND_INFO[token.kind].label}</Badge>
                          </Td>
                          <Td>{token.label}</Td>
                          <Td className="text-xs text-ink-3">
                            {token.server_id
                              ? (token.server_name ?? token.server_id)
                              : 'все серверы'}
                          </Td>
                          <Td className="text-xs text-ink-3">
                            <DateTime value={token.created_at} />
                          </Td>
                          <Td className="text-xs text-ink-3">
                            <DateTime value={token.last_fetched_at} fallback="не запрашивался" />
                          </Td>
                          <Td>
                            {token.revoked_at ? (
                              <Badge tone="crit" size="sm">
                                отозван
                              </Badge>
                            ) : (
                              <Badge tone="good" size="sm">
                                активен
                              </Badge>
                            )}
                          </Td>
                          <Td align="right">
                            {/* «⋯», как в карточке и в остальных реестрах (§1.3): красная
                                кнопка в каждой строке отличалась от соседних списков. */}
                            {token.revoked_at ? null : (
                              <RowActions
                                label={`Действия: ${token.label}`}
                                title={token.label}
                                cancelLabel="Отмена"
                                actions={[
                                  {
                                    label: 'Отозвать…',
                                    destructive: true,
                                    onSelect: () => setPendingRevoke(token),
                                  },
                                ]}
                              />
                            )}
                          </Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                }
              />
            )}
          </Card>
        </>
      )}

      {me !== null && canEdit ? (
        <Modal
          open={createOpen}
          onClose={() => {
            if (!creating) setCreateOpen(false);
          }}
          title="Новая ссылка для сервера"
          size="md"
          mobileFullscreen
          closeLabel="Закрыть"
          footer={
            <>
              <Button onClick={() => setCreateOpen(false)} disabled={creating}>
                {created ? 'Готово' : 'Отмена'}
              </Button>
              <Button type="submit" form={createFormId} variant="primary" loading={creating}>
                Создать токен
              </Button>
            </>
          }
        >
          {createOpen ? (
            <form id={createFormId} onSubmit={createToken} className="space-y-3">
              {msgBanner}
              {createdBanner}
              <FieldRow label="Список" htmlFor={kindId}>
                <Select
                  id={kindId}
                  value={kind}
                  onChange={(e) => setKind(e.target.value as RemoteListKind)}
                >
                  <option value="admins">Админы — RemoteAdminListHosts.cfg</option>
                  <option value="bans">Баны — RemoteBanListHosts.cfg</option>
                </Select>
              </FieldRow>
              <FieldRow
                label="Сервер"
                htmlFor={serverSelectId}
                hint="Привязанный токен отдаёт только баны, выданные на этом сервере. Привязка нужна и для переключателей в настройках сервера: они действуют, пока сервер скачивает список."
              >
                <Select
                  id={serverSelectId}
                  value={serverId}
                  onChange={(e) => setServerId(e.target.value)}
                >
                  <option value={ALL_SERVERS}>Все серверы (общий список)</option>
                  {servers.map((server) => (
                    <option key={server.id} value={server.id}>
                      {server.display_name ?? server.slug ?? server.id.slice(0, 8)}
                    </option>
                  ))}
                </Select>
              </FieldRow>
              <FieldRow label="Подпись" htmlFor={labelId}>
                <TextInput
                  id={labelId}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  maxLength={80}
                  placeholder="напр. Training server"
                />
              </FieldRow>
            </form>
          ) : null}
        </Modal>
      ) : null}

      {/* Отзыв необратим: ту же ссылку заново не выдать. Сервер с этой ссылкой получает 404 и загружает
          пустой список; для банов это снимает их со следующего старта матча (docs/operations/remote-lists.md). */}
      <AlertDialog
        open={pendingRevoke !== null}
        onClose={() => {
          if (revoking) return;
          setPendingRevoke(null);
        }}
        title="Отозвать токен"
        body={
          pendingRevoke
            ? `Токен «${pendingRevoke.label}» (${KIND_INFO[pendingRevoke.kind].label.toLowerCase()}) перестанет работать сразу: сервер с этой ссылкой получит 404 и загрузит пустой список. Для списка банов это значит, что баны перестанут действовать со следующего старта матча. Ту же ссылку восстановить нельзя, только создать новый токен.`
            : ''
        }
        confirmLabel="Отозвать токен"
        busy={revoking}
        onConfirm={() => {
          if (pendingRevoke) void revokeToken(pendingRevoke);
        }}
      />
    </>
  );
}
