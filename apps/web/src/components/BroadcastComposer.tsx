'use client';
import { memo, useEffect, useId, useState } from 'react';
import {
  AlertDialog,
  Button,
  Card,
  CardBody,
  CardHeader,
  InlineBanner,
  TextInput,
} from '@/components/ui';
import { ApiError, apiFetch, apiSend } from '@/lib/api';
import { describeApiError } from '@/lib/api-error-text';
import { type MessageTemplate, pickableTemplates, toSingleLine } from '@/lib/messageTemplates';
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
 * Inline composer for sending a server-wide RCON `AdminBroadcast`. Renders
 * nothing when the current user lacks the 'chat' squad permission — callers
 * pass that down as `canChat` (from `GET /api/v1/me`'s `squad_permissions`).
 *
 * Объявление уходит всем игрокам сервера и отменить его нельзя, поэтому отправку
 * подтверждает `AlertDialog` с полным текстом: системный `confirm()` не даёт ни
 * ловушки фокуса, ни возврата фокуса на кнопку, а его вид зависит от браузера.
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
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [showTemplates, setShowTemplates] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const inputId = useId();

  useEffect(() => {
    if (!canChat) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await apiFetch<MessageTemplate[]>('/api/v1/message-templates');
        if (!cancelled) setTemplates(list);
      } catch {
        // Template list is best-effort — the free-text input still works.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canChat]);

  if (!canChat) return null;

  const trimmed = message.trim();
  const tooShort = trimmed.length < BROADCAST_MIN;

  async function handleSend() {
    if (tooShort || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiSend(`/api/v1/servers/${serverId}/broadcast`, {
        method: 'POST',
        json: { message: trimmed },
      });
      setFeedback({ kind: 'ok', text: 'Объявление отправлено' });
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
          pickableTemplates(templates).length > 0 ? (
            <Button variant="plain" size="sm" onClick={() => setShowTemplates((v) => !v)}>
              {showTemplates ? 'Скрыть шаблоны' : 'Шаблоны'}
            </Button>
          ) : null
        }
      />
      <CardBody className="space-y-3">
        {showTemplates ? (
          <TemplatePicker
            templates={templates.filter((template) => !template.body.includes('{player}'))}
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
        cancelLabel="Отмена"
        tone="default"
        busy={busy}
        onConfirm={() => void handleSend()}
      />
    </Card>
  );
});
