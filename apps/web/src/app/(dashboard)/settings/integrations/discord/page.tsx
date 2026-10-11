'use client';
import { useEffect, useRef, useState } from 'react';
import {
  AlertDialog,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Checkbox,
  EmptyState,
  FieldRow,
  IconButton,
  InlineBanner,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
  TrashIcon,
} from '@/components/ui';
import { ApiError, ApiResponseError, apiFetch, apiSend } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { usePolledResource } from '@/lib/use-polled-resource';
import DiscordRoleMappingsSection from './DiscordRoleMappingsSection';
import DiscordStatusChannelsSection from './DiscordStatusChannelsSection';
import DiscordTemplatesSection from './DiscordTemplatesSection';
import {
  DISCORD_EVENT_TYPES,
  type DiscordEventType,
  describeApiError,
  describeTestSendOutcome,
  eventLabel,
  looksLikeWebhookUrl,
  type TestSendOutcome,
} from './discord-events';

const POLL_MS = 60_000;
const NO_WEBHOOKS: WebhookRow[] = [];

interface IntegrationSettings {
  guild_id: string | null;
  enabled: boolean;
  bot_token_configured: boolean;
  bot_token_mask: string | null;
  updated_at: string | null;
}

interface WebhookRow {
  id: string;
  event_type: string;
  channel_label: string | null;
  enabled: boolean;
  mention_everyone: boolean;
  server_id: string | null;
  url_configured: boolean;
  url_mask: string | null;
  created_at: string;
  updated_at: string;
}

type Banner = { kind: 'ok' | 'err'; text: string } | null;

/** Turns a failed API answer into the Russian banner text of `describeApiError`. */
function toBannerError(error: unknown): unknown {
  if (!(error instanceof ApiError)) return new Error(describeLoadError(error));
  const body = error.jsonBody<Record<string, unknown>>() ?? {};
  return new Error(describeApiError(error.status, body.error));
}

async function discordJson<T>(path: string, options?: Parameters<typeof apiFetch<T>>[1]) {
  try {
    return await apiFetch<T>(path, options);
  } catch (error) {
    throw toBannerError(error);
  }
}

export default function DiscordIntegrationPage() {
  // A 403 stops the poll and replaces the page with a notice. Background
  // polls keep the last answer when one fails, so only a failure of the first
  // load reaches the banner.
  const discord = usePolledResource(
    'discord-integration',
    async (signal) => {
      const [integration, webhooks] = await Promise.all([
        apiFetch<IntegrationSettings>('/api/v1/integrations/discord', { signal }),
        apiFetch<WebhookRow[]>('/api/v1/integrations/discord/webhooks', { signal }),
      ]);
      return { integration, webhooks };
    },
    {
      intervalMs: POLL_MS,
      stopPolling: (error) => error instanceof ApiError && error.status === 403,
    },
  );
  const { setData } = discord;
  const integration = discord.data?.integration ?? null;
  const webhooks = discord.data?.webhooks ?? NO_WEBHOOKS;
  const forbidden = discord.error instanceof ApiError && discord.error.status === 403;
  const [guildId, setGuildId] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [botToken, setBotToken] = useState('');
  const [savingIntegration, setSavingIntegration] = useState(false);
  // Guards the poll from clobbering an in-progress edit to Guild ID / enabled
  // (finding #705): a ref (not state) so the always-running `load` closure
  // below reads the latest value instead of the one from the first render.
  // Cleared again once a save makes the form match the server.
  const formDirtyRef = useRef(false);

  const [newEventType, setNewEventType] = useState<DiscordEventType>('ban_issued');
  const [newUrl, setNewUrl] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newMention, setNewMention] = useState(false);
  const [creating, setCreating] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestSendOutcome>>({});
  const [actionBanner, setBanner] = useState<Banner>(null);
  const [pendingDelete, setPendingDelete] = useState<WebhookRow | null>(null);

  const banner: Banner =
    actionBanner ??
    (discord.error && !discord.data && !forbidden
      ? { kind: 'err', text: (toBannerError(discord.error) as Error).message }
      : null);

  // The poll syncs the form with the server unless the operator is editing it (#705).
  useEffect(() => {
    if (integration === null || formDirtyRef.current) return;
    setGuildId(integration.guild_id ?? '');
    setEnabled(integration.enabled);
  }, [integration]);

  async function saveIntegration(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setSavingIntegration(true);
    setBanner(null);
    try {
      const payload: Record<string, unknown> = {
        guild_id: guildId.trim() === '' ? null : guildId.trim(),
        enabled,
      };
      if (botToken.trim() !== '') payload.bot_token = botToken.trim();
      const updated = await discordJson<IntegrationSettings>('/api/v1/integrations/discord', {
        method: 'PUT',
        json: payload,
      });
      setData((prev) => prev && { ...prev, integration: updated });
      // The saved values are now the server's: let the poll sync the form again,
      // otherwise it would ignore a colleague's later change and the next Save
      // would overwrite it.
      formDirtyRef.current = false;
      setGuildId(updated.guild_id ?? '');
      setEnabled(updated.enabled);
      setBotToken('');
      setBanner({ kind: 'ok', text: 'Настройки интеграции сохранены.' });
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setSavingIntegration(false);
    }
  }

  async function createWebhook(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!looksLikeWebhookUrl(newUrl)) {
      setBanner({ kind: 'err', text: 'Укажите корректный Discord webhook URL.' });
      return;
    }
    setCreating(true);
    setBanner(null);
    try {
      const created = await discordJson<WebhookRow>('/api/v1/integrations/discord/webhooks', {
        method: 'POST',
        json: {
          event_type: newEventType,
          webhook_url: newUrl.trim(),
          channel_label: newLabel.trim() === '' ? null : newLabel.trim(),
          mention_everyone: newMention,
        },
      });
      setData((prev) => prev && { ...prev, webhooks: [...prev.webhooks, created] });
      setNewUrl('');
      setNewLabel('');
      setNewMention(false);
      setBanner({ kind: 'ok', text: 'Вебхук добавлен.' });
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setCreating(false);
    }
  }

  async function setWebhookEnabled(row: WebhookRow, enabled: boolean) {
    setBusyId(row.id);
    setBanner(null);
    try {
      const updated = await discordJson<WebhookRow>(
        `/api/v1/integrations/discord/webhooks/${row.id}`,
        { method: 'PUT', json: { enabled } },
      );
      setData(
        (prev) =>
          prev && { ...prev, webhooks: prev.webhooks.map((w) => (w.id === row.id ? updated : w)) },
      );
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  }

  async function deleteWebhook(id: string) {
    setBusyId(id);
    setBanner(null);
    try {
      try {
        await apiSend(`/api/v1/integrations/discord/webhooks/${id}`, { method: 'DELETE' });
      } catch (error) {
        throw toBannerError(error);
      }
      setData((prev) => prev && { ...prev, webhooks: prev.webhooks.filter((w) => w.id !== id) });
      setBanner({ kind: 'ok', text: 'Вебхук удалён.' });
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyId(null);
      setPendingDelete(null);
    }
  }

  async function testWebhook(id: string) {
    setTestingId(id);
    setTestResults((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      type TestBody = { error?: string; status?: number };
      let outcome: TestSendOutcome;
      try {
        const body = await apiFetch<TestBody>(`/api/v1/integrations/discord/webhooks/${id}/test`, {
          method: 'POST',
        });
        outcome = describeTestSendOutcome(true, body ?? {});
      } catch (e) {
        if (e instanceof ApiError)
          outcome = describeTestSendOutcome(false, e.jsonBody<TestBody>() ?? {});
        else if (e instanceof ApiResponseError)
          outcome = { kind: 'err', text: 'Ответ сервера не распознан — отправка не подтверждена' };
        else throw e;
      }
      setTestResults((prev) => ({ ...prev, [id]: outcome }));
    } catch {
      setTestResults((prev) => ({
        ...prev,
        [id]: { kind: 'err', text: 'Сетевая ошибка при отправке.' },
      }));
    } finally {
      setTestingId(null);
    }
  }

  if (forbidden) {
    return (
      <InlineBanner
        tone="warn"
        title="Недостаточно прав"
        description="Для управления интеграциями нужен доступ «Управлять интеграциями»."
      />
    );
  }

  return (
    <>
      <PageHeader
        title="Discord-интеграция"
        subtitle="Настройте бота и вебхуки для уведомлений о событиях серверов. Токен бота и URL вебхуков хранятся в зашифрованном виде и никогда не показываются целиком — только маска."
      />

      {banner ? (
        <InlineBanner tone={banner.kind === 'ok' ? 'good' : 'crit'} title={banner.text} />
      ) : null}

      {!integration ? (
        <Card>
          <Skeleton variant="row" count={4} label="Загрузка настроек Discord" />
        </Card>
      ) : (
        <>
          <Card padding="none" as="section">
            <CardHeader title="Бот и сервер Discord" />
            <form onSubmit={saveIntegration}>
              <CardBody className="space-y-4">
                <FieldRow label="Guild ID">
                  <TextInput
                    value={guildId}
                    onChange={(e) => {
                      formDirtyRef.current = true;
                      setGuildId(e.target.value);
                    }}
                    inputMode="numeric"
                    placeholder="напр. 123456789012345678"
                  />
                </FieldRow>
                <FieldRow
                  label="Токен бота"
                  hint={
                    integration.bot_token_configured ? (
                      <>
                        Задан: <span className="font-mono">{integration.bot_token_mask}</span>.
                        Оставьте поле пустым, чтобы не менять.
                      </>
                    ) : (
                      'Токен ещё не задан.'
                    )
                  }
                >
                  <TextInput
                    type="password"
                    value={botToken}
                    onChange={(e) => setBotToken(e.target.value)}
                    autoComplete="new-password"
                    placeholder={
                      integration.bot_token_configured
                        ? 'Оставьте пустым, чтобы не менять'
                        : 'Вставьте токен бота'
                    }
                  />
                </FieldRow>
                <Checkbox
                  label="Интеграция включена"
                  checked={enabled}
                  onChange={(e) => {
                    formDirtyRef.current = true;
                    setEnabled(e.target.checked);
                  }}
                />
              </CardBody>
              <CardFooter>
                <Button type="submit" variant="primary" loading={savingIntegration}>
                  Сохранить
                </Button>
              </CardFooter>
            </form>
          </Card>

          <Card padding="none" as="section">
            <CardHeader title="Добавить вебхук" />
            <form onSubmit={createWebhook}>
              <CardBody className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <FieldRow label="Тип события">
                    <Select
                      value={newEventType}
                      onChange={(e) => setNewEventType(e.target.value as DiscordEventType)}
                    >
                      {DISCORD_EVENT_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {eventLabel(type)}
                        </option>
                      ))}
                    </Select>
                  </FieldRow>
                  <FieldRow label="Метка канала">
                    <TextInput
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      maxLength={100}
                      placeholder="напр. #bans"
                    />
                  </FieldRow>
                </div>
                <FieldRow
                  label="Webhook URL"
                  hint="Записывается, но никогда не показывается целиком."
                >
                  <TextInput
                    type="password"
                    className="font-mono"
                    value={newUrl}
                    onChange={(e) => setNewUrl(e.target.value)}
                    autoComplete="off"
                    placeholder="https://discord.com/api/webhooks/…"
                  />
                </FieldRow>
                <Checkbox
                  label="Упоминать @everyone"
                  checked={newMention}
                  onChange={(e) => setNewMention(e.target.checked)}
                />
              </CardBody>
              <CardFooter>
                <Button type="submit" variant="primary" loading={creating}>
                  Добавить вебхук
                </Button>
              </CardFooter>
            </form>
          </Card>

          <Card padding="none" as="section">
            <CardHeader title="Вебхуки" count={webhooks.length > 0 ? webhooks.length : undefined} />
            {webhooks.length === 0 ? (
              <EmptyState
                title="Вебхуков пока нет"
                description="Добавьте первый вебхук формой выше — до этого события никуда не уходят."
              />
            ) : (
              <Table ariaLabel="Вебхуки Discord">
                <TableHead>
                  <tr>
                    <Th>Событие</Th>
                    <Th>Канал</Th>
                    <Th>URL</Th>
                    <Th>@everyone</Th>
                    <Th>Состояние</Th>
                    <Th>Проверка</Th>
                    <Th align="right">Действия</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {webhooks.map((row) => (
                    <TableRow key={row.id}>
                      <Td>{eventLabel(row.event_type)}</Td>
                      <Td className="text-ink-2">{row.channel_label ?? '—'}</Td>
                      <Td className="font-mono text-2xs text-ink-3">
                        {row.url_mask ?? 'не расшифровывается'}
                      </Td>
                      <Td className="text-ink-2">{row.mention_everyone ? 'да' : '—'}</Td>
                      <Td>
                        <span className="flex items-center gap-2">
                          <span className="text-xs text-ink-3">{row.enabled ? 'Вкл' : 'Выкл'}</span>
                          <Switch
                            label={`Включить вебхук «${eventLabel(row.event_type)}»`}
                            checked={row.enabled}
                            disabled={busyId === row.id}
                            onChange={(next) => void setWebhookEnabled(row, next)}
                          />
                        </span>
                      </Td>
                      <Td>
                        <div className="flex flex-col items-start gap-1">
                          <Button
                            size="sm"
                            loading={testingId === row.id}
                            onClick={() => void testWebhook(row.id)}
                          >
                            Тест
                          </Button>
                          {testResults[row.id] ? (
                            <span
                              className={
                                testResults[row.id]?.kind === 'ok'
                                  ? 'text-2xs text-good'
                                  : 'text-2xs text-crit'
                              }
                            >
                              {testResults[row.id]?.text}
                            </span>
                          ) : null}
                        </div>
                      </Td>
                      <Td align="right">
                        <IconButton
                          icon={<TrashIcon />}
                          label={`Удалить вебхук «${eventLabel(row.event_type)}»`}
                          size="sm"
                          tone="destructive"
                          disabled={busyId === row.id}
                          onClick={() => setPendingDelete(row)}
                        />
                      </Td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        </>
      )}

      <DiscordTemplatesSection />
      <DiscordRoleMappingsSection />
      <DiscordStatusChannelsSection />

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить вебхук"
        body={
          pendingDelete
            ? `Вебхук «${eventLabel(pendingDelete.event_type)}»${pendingDelete.channel_label ? ` (${pendingDelete.channel_label})` : ''} будет удалён вместе с сохранённым адресом. Уведомления по этому событию перестанут уходить.`
            : ''
        }
        confirmLabel="Удалить вебхук"
        cancelLabel="Отмена"
        tone="destructive"
        busy={pendingDelete !== null && busyId === pendingDelete.id}
        onConfirm={() => {
          if (pendingDelete) void deleteWebhook(pendingDelete.id);
        }}
      />
    </>
  );
}
