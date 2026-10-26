'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { AlertDialog, Button, InlineBanner, Modal, TextInput } from '@/components/ui';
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

// Mirrors the zod body schema on
// POST /api/v1/servers/:serverId/squads/:squadId/message.
const MESSAGE_MIN = 2;
const MESSAGE_MAX = 300;

/** Russian texts for the machine error codes of `POST /api/v1/servers/:id/squads/:id/message`. */
const SEND_ERROR_MESSAGES: Record<string, string> = {
  unauthenticated: 'Сессия истекла: войдите в панель заново',
  forbidden: 'Недостаточно прав для отправки сообщений',
  squad_message_failed: 'Сообщение не доставлено ни одному игроку отряда',
};

/** Per-member delivery outcome in the `recipients` array of the API answer. */
interface SquadRecipient {
  name: string;
  ok: boolean;
  /** `unconfirmed`: the game answered without a verified success text; absent from an older API. */
  outcome?: string;
}

interface Feedback {
  tone: 'good' | 'warn' | 'crit';
  title: string;
  description?: string;
}

/**
 * Turns the per-member outcomes into the operator-facing result. A `200`
 * answer is not proof of delivery: an empty squad yields `recipients: []` and
 * a partial RCON failure leaves some members unwarned.
 */
function describeDelivery(recipients: SquadRecipient[]): Feedback {
  if (recipients.length === 0) {
    return {
      tone: 'warn',
      title: 'Сообщение никому не доставлено',
      description: 'В отряде сейчас нет игроков.',
    };
  }
  const failed = recipients.filter((recipient) => !recipient.ok);
  if (failed.length === 0) {
    return recipients.some((recipient) => recipient.outcome === 'unconfirmed')
      ? {
          tone: 'good',
          title: 'Сообщение отправлено',
          description: 'Игра не подтвердила получение.',
        }
      : { tone: 'good', title: 'Сообщение отправлено' };
  }
  return {
    tone: 'warn',
    title: `Доставлено ${recipients.length - failed.length} из ${recipients.length}`,
    description: `Не доставлено: ${failed.map((recipient) => recipient.name).join(', ')}`,
  };
}

export interface SquadMessageTarget {
  serverId: string;
  /** Display name of the server, substituted for `{server}` in templates; null when unknown. */
  serverName: string | null;
  teamId: number;
  squadId: number;
  label: string;
  /** Squad leader's in-game name, substituted for `{player}` in templates. */
  leaderName: string | null;
}

/**
 * Modal for warning every current member of one squad (RCON `AdminWarn`,
 * one call per player). `target` is null when the modal is closed. Template
 * previews substitute `{player}` with the squad leader's nickname, if known.
 */
export function SquadMessageModal({
  target,
  onOpenChange,
}: {
  target: SquadMessageTarget | null;
  onOpenChange: (open: boolean) => void;
}) {
  // Best-effort: without the template list the free-text input still works.
  const templates =
    useApiResource<MessageTemplate[]>(target ? '/api/v1/message-templates' : null).data ?? [];
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!target) return;
    setMessage('');
    setFeedback(null);
    setConfirming(false);
  }, [target]);

  if (!target) return null;

  const tokenContext = {
    ...(target.leaderName ? { player: target.leaderName } : {}),
    ...(target.serverName ? { server: target.serverName } : {}),
  };
  const offeredTemplates = resolvableTemplates(templates, tokenContext);
  const trimmed = message.trim();
  const tooShort = trimmed.length < MESSAGE_MIN;

  // Пока запрос в полёте, окно не закрывается: результат отправки иначе теряется.
  function close() {
    if (busy) return;
    onOpenChange(false);
  }

  async function handleSend() {
    if (!target || tooShort || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const body = await apiFetch<{ recipients?: SquadRecipient[] }>(
        `/api/v1/servers/${target.serverId}/squads/${target.squadId}/message?team_id=${target.teamId}`,
        { method: 'POST', json: { message: trimmed } },
      );
      // Ответ без `recipients` (старый API) считается доставкой всем.
      const result: Feedback = body.recipients
        ? describeDelivery(body.recipients)
        : { tone: 'good', title: 'Сообщение отправлено' };
      setFeedback(result);
      if (result.tone === 'good') setMessage('');
    } catch (err) {
      const text =
        err instanceof ApiError
          ? describeApiError(err, SEND_ERROR_MESSAGES, 'Не удалось отправить сообщение')
          : (err as Error).message;
      setFeedback({ tone: 'crit', title: 'Сообщение не отправлено', description: text });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <>
      <Modal
        open
        onClose={close}
        title={`Сообщение отряду «${target.label}»`}
        description="Предупреждение получит каждый, кто сейчас состоит в отряде."
        closeLabel="Закрыть"
        dismissible={trimmed.length === 0 && !busy}
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={busy}>
              Отмена
            </Button>
            <Button
              variant="primary"
              onClick={() => setConfirming(true)}
              disabled={tooShort}
              loading={busy}
            >
              Отправить
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {pickableTemplates(offeredTemplates).length > 0 ? (
            <TemplatePicker
              templates={offeredTemplates}
              context={tokenContext}
              onSelect={(text) => {
                setMessage(toSingleLine(text).slice(0, MESSAGE_MAX));
                inputRef.current?.focus();
              }}
            />
          ) : null}

          <div>
            <label htmlFor={inputId} className="sr-only">
              Текст сообщения
            </label>
            <TextInput
              ref={inputRef}
              id={inputId}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={MESSAGE_MAX}
              placeholder="Текст сообщения (мин. 2 символа)"
            />
          </div>

          {feedback ? (
            <InlineBanner
              tone={feedback.tone}
              title={feedback.title}
              description={feedback.description}
            />
          ) : null}
        </div>
      </Modal>

      <AlertDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Отправить сообщение отряду"
        body={`Отряд «${target.label}» получит: «${trimmed}»`}
        confirmLabel="Отправить сообщение"
        tone="default"
        busy={busy}
        onConfirm={() => void handleSend()}
      />
    </>
  );
}
