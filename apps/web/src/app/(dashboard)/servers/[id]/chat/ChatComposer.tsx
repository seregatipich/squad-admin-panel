'use client';

import { SendHorizontalIcon } from 'lucide-react';
import { useId, useState } from 'react';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from '@/components/shadcn/input-group';
import { TemplatePicker } from '@/components/TemplatePicker';
import { AlertDialog, InlineBanner } from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';
import { describeApiError } from '@/lib/api-error-text';
import { type MessageTemplate, pickableTemplates, toSingleLine } from '@/lib/messageTemplates';
import { useApiResource } from '@/lib/use-polled-resource';

const BROADCAST_MIN = 2;
const BROADCAST_MAX = 300;

const SEND_ERROR_MESSAGES: Record<string, string> = {
  unauthenticated: 'Сессия истекла: войдите в панель заново',
  forbidden: 'Недостаточно прав для отправки объявлений',
  broadcast_failed: 'Не удалось доставить объявление на сервер',
};

/**
 * Announcement field at the bottom of the server chat. Renders nothing without `canChat`.
 * Enter asks for confirmation: the message reaches every player and cannot be taken back.
 */
export function ChatComposer({
  serverId,
  serverName,
  canChat,
  fieldId,
  largeText = false,
  onSent,
}: {
  serverId: string;
  serverName: string;
  canChat: boolean;
  fieldId?: string;
  /** 16px type so a phone browser does not zoom the page when the field is focused. */
  largeText?: boolean;
  onSent: (message: string, requestId: string) => void;
}) {
  const templates =
    useApiResource<MessageTemplate[]>(canChat ? '/api/v1/message-templates' : null).data ?? [];
  const [showTemplates, setShowTemplates] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const generatedId = useId();
  const inputId = fieldId ?? generatedId;

  if (!canChat) return null;

  const trimmed = toSingleLine(message).trim();
  const tooShort = trimmed.length < BROADCAST_MIN;
  const nearCap = trimmed.length >= 280;

  function write(next: string) {
    setMessage(toSingleLine(next).slice(0, BROADCAST_MAX));
  }

  async function handleSend() {
    if (tooShort || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const sent = await apiFetch<{ request_id?: string }>(
        `/api/v1/servers/${serverId}/broadcast`,
        {
          method: 'POST',
          json: { message: trimmed },
        },
      );
      const requestId =
        typeof sent?.request_id === 'string' ? sent.request_id : `local-${Date.now()}`;
      onSent(trimmed, requestId);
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
    <div className="space-y-2 px-3 py-2">
      {showTemplates ? (
        <TemplatePicker
          templates={templates}
          context={{ server: serverName }}
          onSelect={(text) => {
            write(text);
            setShowTemplates(false);
          }}
        />
      ) : null}
      <InputGroup>
        <InputGroupAddon align="block-start" className="border-b border-line">
          <InputGroupText className="text-2xs text-ink-3">Кому: всем игрокам</InputGroupText>
          {pickableTemplates(templates).length > 0 ? (
            <InputGroupButton
              variant="ghost"
              className="ml-auto h-7 px-2 text-2xs"
              onClick={() => setShowTemplates((open) => !open)}
            >
              {showTemplates ? 'Скрыть шаблоны' : 'Шаблоны'}
            </InputGroupButton>
          ) : null}
        </InputGroupAddon>
        <label htmlFor={inputId} className="sr-only">
          Текст объявления
        </label>
        <InputGroupTextarea
          id={inputId}
          value={message}
          rows={1}
          maxLength={BROADCAST_MAX}
          placeholder="Текст объявления (мин. 2 символа)"
          className={`max-h-32 min-h-8 px-2.5 py-1.5 ${largeText ? 'text-base' : 'text-[13px]'}`}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              if (!tooShort) setConfirming(true);
            }
          }}
        />
        <InputGroupAddon align="block-end" className="border-t border-line">
          <span
            className={`font-mono text-2xs tabular-nums ${nearCap ? 'text-warn' : 'text-ink-3'}`}
          >
            {trimmed.length}/{BROADCAST_MAX}
          </span>
          <InputGroupButton
            variant="default"
            size="icon-sm"
            aria-label="Отправить объявление"
            className="ml-auto"
            disabled={tooShort || busy}
            onClick={() => setConfirming(true)}
          >
            <SendHorizontalIcon aria-hidden="true" />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {feedback ? (
        <InlineBanner
          tone={feedback.kind === 'ok' ? 'good' : 'crit'}
          title={feedback.kind === 'ok' ? feedback.text : 'Объявление не отправлено'}
          description={feedback.kind === 'ok' ? undefined : feedback.text}
        />
      ) : null}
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
    </div>
  );
}

export function broadcastFieldId(serverId: string): string {
  return `server-broadcast-${serverId}`;
}
