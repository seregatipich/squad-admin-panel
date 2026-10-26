'use client';
import { memo, useId, useState } from 'react';
import {
  AlertDialog,
  Button,
  Card,
  CardBody,
  CardHeader,
  InlineBanner,
  TextInput,
} from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';
import { describeApiError } from '@/lib/api-error-text';
import {
  type MessageTemplate,
  pickableTemplates,
  resolvableTemplates,
  toSingleLine,
} from '@/lib/messageTemplates';
import { useApiResource } from '@/lib/use-polled-resource';
import { TemplatePicker } from './TemplatePicker';

// Mirrors the zod body schema on POST /api/v1/servers/:serverId/broadcast
// (apps/api/src/routes/server-messaging.ts).
const BROADCAST_MIN = 2;
const BROADCAST_MAX = 300;

/** Russian texts for the machine error codes of `POST /api/v1/servers/:id/broadcast`. */
const SEND_ERROR_MESSAGES: Record<string, string> = {
  unauthenticated: 'Сессия истекла: войдите в панель заново',
  forbidden: 'Недостаточно прав для отправки объявлений',
  broadcast_failed: 'Не удалось доставить объявление на сервер',
};

/**
 * Inline composer for a server-wide RCON `AdminBroadcast`; renders nothing without the 'chat' squad permission (`canChat`).
 * Объявление уходит всем игрокам и необратимо, поэтому отправку подтверждает `AlertDialog` с полным текстом (а не `confirm()`).
 */
/**
 * Composer for the server-wide in-game announcement.
 *
 * `serverName` fills the `{server}` template token; templates addressed to a single
 * player (`{player}`) are not offered because a broadcast has no recipient to name.
 */
export const BroadcastComposer = memo(function BroadcastComposer({
  serverId,
  serverName,
  canChat,
}: {
  serverId: string;
  serverName: string;
  canChat: boolean;
}) {
  // Best-effort: without the template list the free-text input still works.
  const templates =
    useApiResource<MessageTemplate[]>(canChat ? '/api/v1/message-templates' : null).data ?? [];
  const [showTemplates, setShowTemplates] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const inputId = useId();

  if (!canChat) return null;

  const trimmed = message.trim();
  const tooShort = trimmed.length < BROADCAST_MIN;
  const broadcastTemplates = resolvableTemplates(templates, { server: serverName });

  async function handleSend() {
    if (tooShort || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const body = await apiFetch<{ outcome?: string }>(`/api/v1/servers/${serverId}/broadcast`, {
        method: 'POST',
        json: { message: trimmed },
      });
      // Игра ответила без известной ошибки, но подтверждающего текста нет: это не «доставлено».
      setFeedback({
        kind: 'ok',
        text:
          body?.outcome === 'unconfirmed'
            ? 'Объявление отправлено, игра не подтвердила получение'
            : 'Объявление отправлено',
      });
      setMessage('');
    } catch (err) {
      if (err instanceof ApiError) {
        setFeedback({
          kind: 'err',
          text: describeApiError(err, SEND_ERROR_MESSAGES, 'Не удалось отправить объявление'),
        });
      } else {
        setFeedback({ kind: 'err', text: (err as Error).message });
      }
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Объявление всем игрокам"
        actions={
          pickableTemplates(broadcastTemplates).length > 0 ? (
            <Button variant="plain" size="sm" onClick={() => setShowTemplates((v) => !v)}>
              {showTemplates ? 'Скрыть шаблоны' : 'Шаблоны'}
            </Button>
          ) : null
        }
      />
      <CardBody className="space-y-3">
        {showTemplates ? (
          <TemplatePicker
            templates={broadcastTemplates}
            context={{ server: serverName }}
            onSelect={(text) => {
              setMessage(toSingleLine(text).slice(0, BROADCAST_MAX));
              setShowTemplates(false);
            }}
          />
        ) : null}
        <div className="flex gap-2">
          <div className="flex-1">
            <label htmlFor={inputId} className="sr-only">
              Текст объявления
            </label>
            <TextInput
              id={inputId}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Текст объявления (мин. 2 символа)"
              maxLength={BROADCAST_MAX}
            />
          </div>
          <Button
            variant="primary"
            onClick={() => setConfirming(true)}
            disabled={tooShort}
            loading={busy}
          >
            Отправить
          </Button>
        </div>
        {feedback ? (
          <InlineBanner
            tone={feedback.kind === 'ok' ? 'good' : 'crit'}
            title={feedback.kind === 'ok' ? feedback.text : 'Объявление не отправлено'}
            description={feedback.kind === 'ok' ? undefined : feedback.text}
          />
        ) : null}
      </CardBody>

      <AlertDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Отправить объявление"
        body={`Объявление увидят все игроки на сервере: «${trimmed}»`}
        confirmLabel="Отправить объявление"
        tone="default"
        busy={busy}
        onConfirm={() => void handleSend()}
      />
    </Card>
  );
});
