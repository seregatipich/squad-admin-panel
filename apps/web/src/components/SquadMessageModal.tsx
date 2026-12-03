'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { AlertDialog, Button, InlineBanner, Modal, TextInput } from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';
import { describeApiError } from '@/lib/api-error-text';

// `POST /servers/{id}/squads/{teamId}/{squadId}/message` (`MessageRequest`).
const MESSAGE_MIN = 2;
const MESSAGE_MAX = 300;

/** Russian texts for the error codes of the squad message command. */
const SEND_ERROR_MESSAGES: Record<string, string> = {
  unauthenticated: 'Сессия истекла: войдите в панель заново',
  forbidden: 'Недостаточно прав для отправки сообщений',
  not_found: 'Отряда уже нет на сервере',
  command_failed: 'Игра не приняла сообщение',
  timeout: 'Игровой сервер не ответил вовремя',
};

interface Feedback {
  tone: 'good' | 'warn' | 'crit';
  title: string;
  description?: string;
}

export interface SquadMessageTarget {
  serverId: string;
  /** Display name of the server, for the dialog caption; null when unknown. */
  serverName: string | null;
  teamId: number;
  squadId: number;
  label: string;
  /** Squad leader's in-game name, shown in the dialog; null when unknown. */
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
      // Ответ — строка журнала (`action_id`), без поимённой доставки: бэкенд её не сообщает.
      await apiFetch<unknown>(
        `/api/v1/servers/${target.serverId}/squads/${target.teamId}/${target.squadId}/message`,
        { method: 'POST', json: { message: trimmed } },
      );
      setFeedback({ tone: 'good', title: 'Сообщение отправлено' });
      setMessage('');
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
