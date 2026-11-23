'use client';

import { useState } from 'react';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import { ListCard, ResponsiveList } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  DateTime,
  EmptyState,
  InlineBanner,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { apiFetch, apiSend } from '@/lib/api';
import { formatDateOrDash } from '@/lib/format';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';
import { Code } from './sections';

const POLL_MS = 30_000;

/** A token as `GET /api/v1/servers/:id/config-snapshot-tokens` lists it: never the secret itself. */
export interface ConfigSnapshotToken {
  id: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** The answer of the create call, the only one that carries the raw token. */
interface CreatedConfigSnapshotToken {
  id: string;
  token: string;
  ingest_url: string;
  instance: string;
  install_snippet: string;
}

function parseTokens(body: unknown): ConfigSnapshotToken[] | null {
  if (typeof body !== 'object' || body === null) return null;
  const { tokens } = body as { tokens?: unknown };
  return Array.isArray(tokens) ? (tokens as ConfigSnapshotToken[]) : null;
}

/**
 * Секция настроек внешнего сервера «Копия конфигов с игрового хоста» (issue #212).
 *
 * Игровой хост сам отправляет копии своих .cfg в панель таймером `squad-config-push`; панель к
 * хосту не подключается. Здесь оператор с правом `config:edit` создаёт токен для этого таймера,
 * видит, когда токен использовался последний раз, и отзывает его. Сырой токен и команды установки
 * приходят один раз, в ответе на создание, и живут только в памяти страницы до «Скрыть».
 * Порядок установки на хосте: docs/operations/config-snapshot-push.md.
 *
 * @param serverId Внешний сервер, для которого выпускаются токены.
 */
export function ConfigSnapshotSection({ serverId }: { serverId: string }) {
  const { me } = useMe();
  const canEdit = hasPermission(me, 'config:edit');
  const tokensPath = `/api/v1/servers/${serverId}/config-snapshot-tokens`;
  const list = useApiResource<ConfigSnapshotToken[]>(tokensPath, {
    parse: parseTokens,
    intervalMs: POLL_MS,
    enabled: canEdit,
  });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedConfigSnapshotToken | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<ConfigSnapshotToken | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const tokens = list.data ?? [];

  async function createToken() {
    setCreating(true);
    setMsg(null);
    try {
      setCreated(await apiFetch<CreatedConfigSnapshotToken>(tokensPath, { method: 'POST' }));
      void list.refresh();
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setCreating(false);
    }
  }

  async function revokeToken(token: ConfigSnapshotToken) {
    setRevoking(true);
    setMsg(null);
    try {
      await apiSend(`${tokensPath}/${token.id}`, { method: 'DELETE' });
      setMsg({ kind: 'ok', text: 'Токен отозван: хост с ним больше не сможет присылать конфиги.' });
      void list.refresh();
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setRevoking(false);
      setPendingRevoke(null);
    }
  }

  async function copySnippet() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.install_snippet);
      setMsg({ kind: 'ok', text: 'Команды скопированы в буфер обмена.' });
    } catch {
      setMsg({
        kind: 'err',
        text: 'Не удалось скопировать: браузер не дал доступ к буферу обмена. Выделите команды и скопируйте вручную.',
      });
    }
  }

  return (
    // biome-ignore lint/correctness/useUniqueElementIds: fixed anchor target for the #config-snapshots deep link from the configs page; rendered once per page
    <section
      id="config-snapshots"
      aria-label="Копия конфигов с игрового хоста"
      className="space-y-3"
    >
      <Card padding="none">
        <CardHeader
          title="Копия конфигов с игрового хоста"
          count={tokens.length > 0 ? tokens.length : undefined}
        />
        <CardBody>
          <p className="text-sm text-ink-2">
            Панель не подключается к хосту этого сервера. Таймер <Code>squad-config-push</Code> на
            хосте раз в две минуты отправляет в панель копии <Code>.cfg</Code>-файлов (пароль RCON и
            токены в ссылках маскируются ещё на хосте), и они видны на вкладке «Конфиги» только для
            чтения, с историей изменений. Создайте токен и выполните показанные команды на хосте от{' '}
            <Code>root</Code>.
          </p>
        </CardBody>
        {me !== null && !canEdit ? (
          <EmptyState
            title="Нет доступа"
            description="Токены копии конфигов доступны пользователям с разрешением config:edit."
          />
        ) : (
          <div className="space-y-3 px-4 pb-4">
            {msg ? (
              <InlineBanner
                tone={msg.kind === 'ok' ? 'good' : 'crit'}
                title={msg.kind === 'ok' ? msg.text : 'Не удалось выполнить запрос'}
                description={msg.kind === 'ok' ? undefined : msg.text}
                onDismiss={() => setMsg(null)}
                dismissLabel="Скрыть сообщение"
              />
            ) : null}
            {list.errorMessage ? (
              <RequestErrorBanner message={list.errorMessage} onRetry={() => void list.refresh()} />
            ) : null}
            {created ? (
              <div data-testid="config-snapshot-created">
                <InlineBanner
                  tone="warn"
                  title="Скопируйте токен и команды сейчас: повторно они не показываются"
                  description={
                    <div className="space-y-2">
                      <p>
                        В панели хранится только хеш токена. Выполните команды на игровом хосте от
                        root, заменив путь в CONFIG_DIR на каталог ServerConfig этого сервера. Если
                        токен утёк, отзовите его и создайте новый.
                      </p>
                      <code className="block break-all rounded-ctl bg-raised px-2.5 py-2 font-mono text-xs text-ink">
                        {created.token}
                      </code>
                      <pre className="overflow-x-auto rounded-ctl bg-raised px-2.5 py-2 font-mono text-xs text-ink">
                        {created.install_snippet}
                      </pre>
                      <Button size="sm" onClick={() => void copySnippet()}>
                        Скопировать команды
                      </Button>
                    </div>
                  }
                  onDismiss={() => setCreated(null)}
                  dismissLabel="Скрыть токен"
                />
              </div>
            ) : null}
            {me === null || list.loading ? (
              <SkeletonTable rows={2} cols={4} label="Загрузка списка токенов" />
            ) : tokens.length === 0 ? (
              <p className="text-sm text-ink-2">
                Токенов пока нет: хост ещё не может присылать конфиги.
              </p>
            ) : (
              // На телефоне — карточки: таблица уходила за край вместе с «Отозвать» (recheck NB2).
              <ResponsiveList
                label="Токены копии конфигов"
                items={tokens}
                getKey={(token) => token.id}
                renderCard={(token) => (
                  <ListCard
                    title={`Создан ${formatDateOrDash(token.created_at)}`}
                    status={<TokenStatus revoked={Boolean(token.revoked_at)} />}
                    meta={`Отправка: ${formatDateOrDash(token.last_used_at, 'ещё не отправлял')}`}
                    actions={
                      token.revoked_at ? null : (
                        <Button size="sm" onClick={() => setPendingRevoke(token)}>
                          Отозвать
                        </Button>
                      )
                    }
                  />
                )}
                table={
                  <Table ariaLabel="Токены копии конфигов">
                    <TableHead>
                      <tr>
                        <Th>Создан</Th>
                        <Th>Последняя отправка</Th>
                        <Th>Статус</Th>
                        <Th align="right" width="8rem">
                          Действие
                        </Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {tokens.map((token) => (
                        <TableRow key={token.id}>
                          <Td className="text-xs text-ink-3">
                            <DateTime value={token.created_at} />
                          </Td>
                          <Td className="text-xs text-ink-3">
                            <DateTime value={token.last_used_at} fallback="ещё не отправлял" />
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
                            {token.revoked_at ? null : (
                              <Button size="sm" onClick={() => setPendingRevoke(token)}>
                                Отозвать
                              </Button>
                            )}
                          </Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                }
              />
            )}
            <div className="flex justify-end">
              <Button
                variant="primary"
                loading={creating}
                disabled={me === null}
                onClick={() => void createToken()}
              >
                Создать токен
              </Button>
            </div>
          </div>
        )}
      </Card>
      <AlertDialog
        open={pendingRevoke !== null}
        onClose={() => {
          if (revoking) return;
          setPendingRevoke(null);
        }}
        title="Отозвать токен"
        body="Хост с этим токеном сразу перестанет обновлять копию конфигов: панель будет отвечать ему 401. Уже полученные копии и их история останутся. Тот же токен восстановить нельзя, только создать новый."
        confirmLabel="Отозвать токен"
        busy={revoking}
        onConfirm={() => {
          if (pendingRevoke) void revokeToken(pendingRevoke);
        }}
      />
    </section>
  );
}

function TokenStatus({ revoked }: { revoked: boolean }) {
  return revoked ? (
    <Badge tone="crit" size="sm">
      отозван
    </Badge>
  ) : (
    <Badge tone="good" size="sm">
      активен
    </Badge>
  );
}
