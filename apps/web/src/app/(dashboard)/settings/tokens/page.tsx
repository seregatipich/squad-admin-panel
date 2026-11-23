'use client';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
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
  KeyIcon,
  Modal,
  PageHeader,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { ApiError, apiFetch, apiSend } from '@/lib/api';
import { describeKnownError } from '@/lib/api-error-text';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { ScopePicker } from './ScopePicker';

const POLL_MS = 30_000;

interface ApiToken {
  id: string;
  name: string;
  scopes: string[];
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

interface CreateResponse extends ApiToken {
  plaintext: string;
}

const CREATE_ERROR_MESSAGES: Record<string, string> = {
  too_many_active_tokens: 'Слишком много активных токенов: отзовите ненужные и повторите.',
  invalid_scopes:
    'Среди выбранных скоупов есть недоступные вам. Обновите страницу и выберите заново.',
};

export default function TokensPage() {
  const { me } = useMe();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<ApiToken | null>(null);
  const [justCreated, setJustCreated] = useState<CreateResponse | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  // §2.G: создание — в диалоге поверх списка, ошибки формы показываются в нём же.
  const [createOpen, setCreateOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const formId = useId();
  const nameInputId = useId();

  // POST /me/tokens answers 403 without api_token:create, so the form is offered only to those who hold it.
  const canCreate = hasPermission(me, 'api_token:create');

  const heldPermissions = useMemo(() => (me ? [...me.permissions].sort() : []), [me]);

  // Bumped by every load and every completed mutation: a poll that started earlier
  // would otherwise overwrite the list with data older than the user's own change.
  const listGeneration = useRef(0);

  const load = useCallback(async () => {
    listGeneration.current += 1;
    const generation = listGeneration.current;
    try {
      const freshTokens = await apiFetch<ApiToken[]>('/api/v1/me/tokens');
      if (generation !== listGeneration.current) return;
      setTokens(freshTokens);
      // Удачный опрос отменяет ошибку, но не подтверждение действия: «Токен
      // отозван» оператор должен успеть прочитать.
      setMsg((prev) => (prev?.kind === 'err' ? null : prev));
    } catch (e) {
      if (generation === listGeneration.current) {
        setMsg({ kind: 'err', text: describeLoadError(e) });
      }
    }
  }, []);

  // A token cannot carry a scope the caller no longer holds (invalid_scopes).
  useEffect(() => {
    if (!me) return;
    setSelectedScopes((prev) => {
      const kept = [...prev].filter((scope) => me.permissions.includes(scope));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [me]);

  useEffect(() => {
    void load();
    // A hidden tab has nobody to show the list to.
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // Диалог открывается `showModal()` в эффекте `Modal`, он срабатывает раньше этого: фокус
  // сразу в поле «Имя», как раньше при переходе из пустого состояния (§1.6).
  useEffect(() => {
    if (createOpen) document.getElementById(nameInputId)?.focus();
  }, [createOpen, nameInputId]);

  function openCreate() {
    setFormError(null);
    setCreateOpen(true);
  }

  async function createToken(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Укажите имя токена.');
      return;
    }
    setCreating(true);
    setFormError(null);
    setMsg(null);
    try {
      let created: CreateResponse;
      try {
        created = await apiFetch<CreateResponse>('/api/v1/me/tokens', {
          method: 'POST',
          json: { name: name.trim(), scopes: Array.from(selectedScopes) },
        });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        setFormError(describeKnownError(e, CREATE_ERROR_MESSAGES));
        return;
      }
      listGeneration.current += 1;
      setJustCreated(created);
      setTokens((prev) => [
        ...prev,
        {
          id: created.id,
          name: created.name,
          scopes: created.scopes,
          last_used_at: null,
          created_at: created.created_at,
          revoked_at: null,
        },
      ]);
      setName('');
      setSelectedScopes(new Set());
      setCreateOpen(false);
    } catch (e) {
      setFormError(describeLoadError(e));
    } finally {
      setCreating(false);
    }
  }

  async function revokeToken(id: string) {
    setRevokingId(id);
    setMsg(null);
    try {
      await apiSend(`/api/v1/me/tokens/${id}`, { method: 'DELETE' });
      listGeneration.current += 1;
      setTokens((prev) =>
        prev.map((t) => (t.id === id ? { ...t, revoked_at: new Date().toISOString() } : t)),
      );
      setMsg({ kind: 'ok', text: 'Токен отозван.' });
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setRevokingId(null);
      setPendingRevoke(null);
    }
  }

  async function copyPlaintext() {
    if (!justCreated) return;
    try {
      await navigator.clipboard.writeText(justCreated.plaintext);
      setMsg({ kind: 'ok', text: 'Токен скопирован в буфер обмена.' });
    } catch {
      setMsg({
        kind: 'err',
        text: 'Не удалось скопировать: браузер не дал доступ к буферу обмена.',
      });
    }
  }

  return (
    <>
      <PageHeader
        title="API-токены"
        subtitle="Доступ скриптов и интеграций к API от вашего имени; секрет показывается один раз."
        actions={
          canCreate ? (
            <Button variant="primary" onClick={openCreate}>
              Новый токен
            </Button>
          ) : undefined
        }
      />

      {msg ? (
        <InlineBanner
          tone={msg.kind === 'ok' ? 'good' : 'crit'}
          title={msg.kind === 'ok' ? msg.text : 'Не удалось выполнить запрос'}
          description={msg.kind === 'ok' ? undefined : msg.text}
          action={
            msg.kind === 'err' ? (
              <Button size="sm" onClick={() => void load()}>
                Повторить
              </Button>
            ) : undefined
          }
          onDismiss={() => setMsg(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}

      {justCreated ? (
        <InlineBanner
          tone="warn"
          title="Сохраните токен сейчас — он больше не будет показан"
          description={
            <div className="space-y-2">
              <code className="block break-all rounded-ctl bg-raised px-2.5 py-2 font-mono text-xs text-ink">
                {justCreated.plaintext}
              </code>
              <Button size="sm" onClick={() => void copyPlaintext()}>
                Скопировать
              </Button>
            </div>
          }
          onDismiss={() => setJustCreated(null)}
          dismissLabel="Скрыть токен"
        />
      ) : null}

      {me !== null && !canCreate ? (
        <p className="text-xs text-ink-3">
          Создавать токены может только пользователь с разрешением{' '}
          <span className="font-mono">api_token:create</span>. Уже выпущенные токены можно отозвать
          ниже.
        </p>
      ) : null}

      <Card padding="none">
        <CardHeader title="Токены" count={tokens.length > 0 ? tokens.length : undefined} />
        {me === null ? (
          <div className="p-3">
            <SkeletonTable rows={3} cols={6} label="Загрузка списка токенов" />
          </div>
        ) : tokens.length === 0 ? (
          <EmptyState
            icon={<KeyIcon />}
            title="Токенов пока нет"
            description="Токен нужен, чтобы скрипт или интеграция могли обращаться к API."
            action={
              canCreate ? (
                // §1.6: пустое состояние ведёт к действию — к диалогу создания (§2.G).
                <Button size="sm" onClick={openCreate}>
                  Новый токен
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table ariaLabel="API-токены">
            <TableHead>
              <tr>
                <Th>Имя</Th>
                <Th>Скоупы</Th>
                <Th>Создан</Th>
                <Th>Использован</Th>
                <Th>Статус</Th>
                <Th align="right" width="8rem">
                  Действие
                </Th>
              </tr>
            </TableHead>
            <TableBody>
              {tokens.map((t) => (
                <TableRow key={t.id} interactive>
                  <Td>{t.name}</Td>
                  <Td>
                    {t.scopes.length === 0 ? (
                      <span className="text-xs text-ink-3">—</span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {t.scopes.map((s) => (
                          <Badge key={s} size="sm">
                            {s}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </Td>
                  <Td className="text-xs text-ink-3">
                    <DateTime value={t.created_at} />
                  </Td>
                  <Td className="text-xs text-ink-3">
                    <DateTime value={t.last_used_at} />
                  </Td>
                  <Td>
                    {t.revoked_at ? (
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
                    {t.revoked_at ? null : (
                      <Button
                        size="sm"
                        loading={revokingId === t.id}
                        onClick={() => setPendingRevoke(t)}
                      >
                        Отозвать
                      </Button>
                    )}
                  </Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {canCreate ? (
        <Modal
          open={createOpen}
          onClose={() => {
            if (!creating) setCreateOpen(false);
          }}
          title="Новый токен"
          description="Пресет ставит галочки; права, которых у вас нет, токен получить не может."
          size="md"
          mobileFullscreen
          closeLabel="Закрыть"
          footer={
            <>
              <Button onClick={() => setCreateOpen(false)} disabled={creating}>
                Отмена
              </Button>
              <Button type="submit" form={formId} variant="primary" loading={creating}>
                Создать токен
              </Button>
            </>
          }
        >
          {createOpen ? (
            <form id={formId} onSubmit={createToken} className="space-y-4">
              {formError ? <InlineBanner tone="crit" title={formError} /> : null}
              <FieldRow label="Имя" htmlFor={nameInputId}>
                <TextInput
                  id={nameInputId}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={100}
                  placeholder="напр. CI runner, Discord bot"
                />
              </FieldRow>
              <ScopePicker
                held={heldPermissions}
                selected={selectedScopes}
                onChange={setSelectedScopes}
              />
            </form>
          ) : null}
        </Modal>
      ) : null}

      {/* Отзыв необратим — тот же секрет обратно не выдаётся, — поэтому тон
          критический (дизайн-система, §5). Ввода строки-подтверждения нет:
          уничтожается один ключ доступа, а не данные, и его владелец всегда
          может выпустить новый. */}
      <AlertDialog
        open={pendingRevoke !== null}
        onClose={() => {
          if (revokingId !== null) return;
          setPendingRevoke(null);
        }}
        title="Отозвать токен"
        body={
          pendingRevoke
            ? `Токен «${pendingRevoke.name}» перестанет работать сразу же, и всё, что им пользуется, получит 401. Это действие необратимо — восстановить тот же секрет нельзя, только выпустить новый.`
            : ''
        }
        confirmLabel="Отозвать токен"
        busy={revokingId !== null}
        onConfirm={() => {
          if (pendingRevoke) void revokeToken(pendingRevoke.id);
        }}
      />
    </>
  );
}
