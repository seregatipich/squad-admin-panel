'use client';
import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertDialog,
  Button,
  ChatIcon,
  Checkbox,
  FieldRow,
  IconButton,
  InlineBanner,
  Modal,
  Select,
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

// Mirrors the zod body schema on
// POST /api/v1/servers/:serverId/players/:playerId/message. The 300-char cap is
// the worker's BROADCAST_MAX_CHARS, asserted again when AdminWarn is built.
const MESSAGE_MIN = 2;
const MESSAGE_MAX = 300;

/** Russian texts for the machine error codes of `POST /api/v1/servers/:id/players/:id/message`. */
const SEND_ERROR_MESSAGES: Record<string, string> = {
  forbidden: 'Недостаточно прав для отправки сообщений',
  player_not_found: 'Игрок не найден',
  player_not_addressable: 'Игрока нельзя адресовать: неизвестен его идентификатор в игре',
  message_failed: 'Не удалось доставить сообщение на сервер',
};

interface ServerOption {
  id: string;
  display_name: string;
}

export interface DirectMessageTarget {
  /** Known on the live roster; null on the player card, which then shows a server select. */
  serverId: string | null;
  /** Display name of `serverId`, substituted for `{server}` in templates; unknown on the player card until a server is picked. */
  serverName?: string;
  playerId: string;
  playerName: string;
}

/**
 * Modal for sending one addressed in-game message (RCON `AdminWarn`) to a single player. `target` is null when closed. When
 * `target.serverId` is null the modal loads the server list and requires picking one. `Записать в карточку` also stores the
 * message in the addressee's chat history.
 *
 * Отправку подтверждает `AlertDialog`, а не `confirm()`: тот блокирует поток, не даёт ловушки фокуса и выглядит по-разному в браузерах.
 */
export function DirectMessageModal({
  target,
  onOpenChange,
}: {
  target: DirectMessageTarget | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [selectedServerId, setSelectedServerId] = useState('');
  const [message, setMessage] = useState('');
  // The server the picked template was resolved for; cleared on manual edits.
  const [templateServerId, setTemplateServerId] = useState<string | null>(null);
  const [logToCard, setLogToCard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const serverSelectId = useId();

  const needsServerPick = target != null && target.serverId === null;
  // Черновик сбрасывается по тому, кому адресовано сообщение, а не по ссылке на
  // `target`: родители (живой состав с секундным тикером) передают новый
  // объект на каждом рендере, и сброс по ссылке стирал бы ввод каждую секунду.
  const targetKey = target ? `${target.serverId ?? ''}:${target.playerId}` : null;
  // Both reads are best-effort: without the template list the free-text input
  // still works, without the server list the select stays empty and send disabled.
  const templates =
    useApiResource<MessageTemplate[]>(targetKey === null ? null : '/api/v1/message-templates')
      .data ?? [];
  const servers =
    useApiResource<{ items?: ServerOption[] }>(needsServerPick ? '/api/v1/servers' : null).data
      ?.items ?? [];

  useEffect(() => {
    if (targetKey === null) return;
    setMessage('');
    setTemplateServerId(null);
    setLogToCard(false);
    setSelectedServerId('');
    setFeedback(null);
    setConfirming(false);
  }, [targetKey]);

  if (!target) return null;

  const trimmed = message.trim();
  const tooShort = trimmed.length < MESSAGE_MIN;
  const serverId = target.serverId ?? (selectedServerId || null);
  const serverName =
    target.serverName ?? servers.find((server) => server.id === serverId)?.display_name;
  const tokenContext = {
    player: target.playerName,
    ...(serverName ? { server: serverName } : {}),
  };
  const offeredTemplates = resolvableTemplates(templates, tokenContext);

  // `{server}` was substituted when the template was picked, so a different server makes the
  // text wrong; drop it rather than send the name of the previous one.
  function pickServer(nextServerId: string) {
    if (templateServerId !== null && templateServerId !== nextServerId) {
      setMessage('');
      setTemplateServerId(null);
    }
    setSelectedServerId(nextServerId);
  }

  // Пока запрос в полёте, окно не закрывается: результат отправки иначе теряется.
  function close() {
    if (busy) return;
    onOpenChange(false);
  }

  async function handleSend() {
    if (!target || tooShort || busy || !serverId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const body = await apiFetch<{ outcome?: string }>(
        `/api/v1/servers/${serverId}/players/${target.playerId}/message`,
        { method: 'POST', json: { message: trimmed, log_to_card: logToCard } },
      );
      // Игра ответила без известной ошибки, но подтверждающего текста нет: это не «доставлено».
      setFeedback({
        kind: 'ok',
        text:
          body?.outcome === 'unconfirmed'
            ? 'Сообщение отправлено, игра не подтвердила получение'
            : 'Сообщение отправлено',
      });
      setMessage('');
    } catch (err) {
      if (err instanceof ApiError) {
        setFeedback({
          kind: 'err',
          text: describeApiError(err, SEND_ERROR_MESSAGES, 'Не удалось отправить сообщение'),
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
    <>
      <Modal
        open
        onClose={close}
        title={`Сообщение игроку «${target.playerName}»`}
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
              disabled={tooShort || !serverId}
              loading={busy}
            >
              Отправить
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {needsServerPick ? (
            <FieldRow label="Сервер" htmlFor={serverSelectId}>
              <Select
                id={serverSelectId}
                value={selectedServerId}
                onChange={(e) => pickServer(e.target.value)}
              >
                <option value="">— выберите сервер —</option>
                {servers.map((server) => (
                  <option key={server.id} value={server.id}>
                    {server.display_name}
                  </option>
                ))}
              </Select>
            </FieldRow>
          ) : null}

          {pickableTemplates(offeredTemplates).length > 0 ? (
            <TemplatePicker
              templates={offeredTemplates}
              context={tokenContext}
              onSelect={(text) => {
                setMessage(toSingleLine(text).slice(0, MESSAGE_MAX));
                setTemplateServerId(serverId);
                // Текст уезжает в поле ниже: фокус переводит туда взгляд и курсор, чтобы заготовку можно было сразу дописать.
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
              onChange={(e) => {
                setMessage(e.target.value);
                setTemplateServerId(null);
              }}
              maxLength={MESSAGE_MAX}
              placeholder="Текст сообщения (мин. 2 символа)"
            />
            <p className="mt-1 text-right text-xs tabular-nums text-ink-3">
              {trimmed.length}/{MESSAGE_MAX}
            </p>
          </div>

          <Checkbox
            label="Записать в карточку"
            checked={logToCard}
            onChange={(e) => setLogToCard(e.target.checked)}
          />

          {feedback ? (
            <InlineBanner
              tone={feedback.kind === 'ok' ? 'good' : 'crit'}
              title={feedback.kind === 'ok' ? feedback.text : 'Сообщение не отправлено'}
              description={feedback.kind === 'ok' ? undefined : feedback.text}
            />
          ) : null}
        </div>
      </Modal>

      <AlertDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Отправить сообщение игроку"
        body={`Игрок «${target.playerName}» получит: «${trimmed}»`}
        confirmLabel="Отправить сообщение"
        tone="default"
        busy={busy}
        onConfirm={() => void handleSend()}
      />
    </>
  );
}

/**
 * Permission-gated «Сообщение» trigger that owns the modal's open state, so a
 * call site adds exactly one JSX line. Renders nothing without the Squad
 * `chat` permission or for a roster entry that never resolved to a panel
 * player (`playerId` null).
 *
 * @param className Собственное оформление кнопки. Нужно строке живого состава,
 *   где действие ужато до 24px, а примитив кнопки начинается с 28px; там, где
 *   его не передали, кнопка берётся из дизайн-системы.
 */
export function DirectMessageButton({
  playerId,
  name,
  canChat,
  serverId = null,
  serverName,
  className,
  variant = 'text',
  buttonSize = 'sm',
  buttonVariant = 'secondary',
}: {
  playerId: string | null;
  name: string;
  canChat: boolean;
  serverId?: string | null;
  /** Display name of `serverId`; fills `{server}` in message templates. */
  serverName?: string;
  className?: string;
  /** Размер и роль штатной кнопки дизайн-системы (без `className`). */
  buttonSize?: 'sm' | 'md' | 'lg';
  buttonVariant?: 'secondary' | 'info' | 'primary';
  /**
   * `icon` — значок-конверт для плотных строк (ростер): подпись живёт в
   * `aria-label` и подсказке. `className` в этом варианте не применяется.
   */
  variant?: 'text' | 'icon';
}) {
  const [open, setOpen] = useState(false);

  if (!canChat || !playerId) return null;

  const label = `Сообщение игроку: ${name}`;

  return (
    <>
      {variant === 'icon' ? (
        <IconButton
          icon={<ChatIcon className="size-4" />}
          label={label}
          onClick={() => setOpen(true)}
        />
      ) : className ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={label}
          className={className}
        >
          Сообщение
        </button>
      ) : (
        <Button
          size={buttonSize}
          variant={buttonVariant}
          onClick={() => setOpen(true)}
          aria-label={label}
        >
          Сообщение
        </Button>
      )}
      <DirectMessageModal
        target={
          open
            ? { serverId, ...(serverName ? { serverName } : {}), playerId, playerName: name }
            : null
        }
        onOpenChange={setOpen}
      />
    </>
  );
}
