'use client';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  BAN_LENGTHS,
  BanLengthField,
  banLengthMinutes,
  isBanLengthValid,
} from '@/components/BanLengthField';
import { type BulkModerationTarget, bulkItemError } from '@/components/BulkModerationModal';
import { AlertDialog, BanIcon, FieldRow, Textarea } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { type BulkResponse, bulkModerate } from '@/lib/data/moderation';
import { BACKEND_ERROR_TEXTS, backendErrorText } from '@/lib/error-texts';
import { describeLoadError } from '@/lib/load-error';
import { triggerPermach } from '@/lib/permach';
import { invalidateReadCache } from '@/lib/read-cache';

type QuickAction = 'warn' | 'kick' | 'ban';

export interface QuickRequest {
  action: QuickAction;
  target: BulkModerationTarget;
}

const QUICK_TITLE: Record<QuickAction, string> = {
  warn: 'Предупредить игрока',
  kick: 'Кикнуть игрока',
  ban: 'Забанить игрока',
};

/** Подпись подтверждающей кнопки называет действие, а не отвечает «Да» (§5). */
const QUICK_CONFIRM: Record<QuickAction, string> = {
  warn: 'Предупредить',
  kick: 'Кик',
  ban: 'Забанить',
};

const QUICK_EXPLANATION: Record<QuickAction, string> = {
  warn: 'Игрок получит предупреждение в игре. Причина попадёт в его карточку.',
  kick: 'Игрок будет отключён от сервера и сможет вернуться сразу же.',
  ban: 'Игрок будет отключён и не сможет зайти на этот сервер до конца срока бана.',
};

const isPermanentBanLength = (banLength: string) =>
  BAN_LENGTHS.some((entry) => entry.permanent && entry.value === banLength);

export { quickAbilities } from './quick-abilities';

const REASON_MAX_LENGTH = 300;

/**
 * Обрезает текст до {@link REASON_MAX_LENGTH} единиц UTF-16, не разрывая суррогатную пару:
 * обрезанная половина эмодзи — битый символ в журнале.
 */
export function truncateReason(text: string): string {
  const cut = text.slice(0, REASON_MAX_LENGTH);
  const last = cut.charCodeAt(cut.length - 1);
  const endsInHighSurrogate = last >= 0xd800 && last <= 0xdbff;
  return endsInHighSurrogate ? cut.slice(0, -1) : cut;
}

const REQUEST_ERROR_LABEL: Record<string, string> = {
  forbidden: 'Недостаточно прав для этого действия',
  not_found: 'Сервер или игрок не найден',
};

/**
 * Одиночное действие модерации из строки ростера (предупреждение, кик, бан).
 *
 * Ходит в `POST /moderation/bulk` с одной целью на этом сервере: бэкенд банит игрока целиком
 * (`bans_service::create` по `players.id`), отдельных банов по EOS, Steam, нику или IP в нём нет.
 * Челленджа с количеством целей нет — он охраняет массовый бан; здесь достаточно подтверждения
 * и обязательной причины.
 */
export function QuickModerationDialog({
  serverId,
  request,
  permissions,
  onClose,
  onApplied,
}: {
  serverId: string;
  request: QuickRequest | null;
  permissions: readonly string[];
  onClose: () => void;
  onApplied: () => void;
}) {
  const [reason, setReason] = useState('');
  const [banLength, setBanLength] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reasonId = useId();
  const lengthId = useId();

  const canBanTemp = permissions.includes('mod:ban_temp');
  const canBanPerm = permissions.includes('mod:ban_perm');
  const banLengths = useMemo(
    () => BAN_LENGTHS.filter((entry) => (entry.permanent ? canBanPerm : canBanTemp)),
    [canBanPerm, canBanTemp],
  );

  const open = request !== null;
  // Причина и срок сбрасываются на каждое открытие: текст, набранный для
  // прошлого игрока, не должен уехать следующему.
  useEffect(() => {
    if (!open) return;
    setReason('');
    setBanLength(banLengths[0]?.value ?? '0');
    setError(null);
  }, [open, banLengths]);

  if (!request) return null;

  const { action, target } = request;

  async function submit() {
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      setError('Укажите причину — она попадёт в карточку игрока и в журнал действий.');
      return;
    }
    // «Свой срок» с пустым числом сериализуется в '', а с нулём — в '0h', который
    // читался бы как «навсегда»: оба случая отсекаем здесь, на русском.
    if (action === 'ban' && !isBanLengthValid(banLength)) {
      setError('Укажите срок бана — число больше нуля и единицу (часов, дней, недель).');
      return;
    }
    setBusy(true);
    setError(null);
    // Карточки игроков кэшируют чтения на 30 с: сбрасываем кэш до запроса и
    // после него, иначе чтение посреди действия показало бы состояние «до».
    invalidateReadCache();
    try {
      let body: BulkResponse;
      try {
        body = await bulkModerate({
          action,
          text: trimmed,
          targets: [{ serverId, player: target.playerId }],
          durationMinutes: action === 'ban' ? banLengthMinutes(banLength) : null,
        });
      } catch (requestError) {
        if (requestError instanceof ApiError) {
          const failed = requestError.jsonBody<{ code?: string }>() ?? {};
          setError(
            REQUEST_ERROR_LABEL[failed.code ?? ''] ??
              (failed.code && Object.hasOwn(BACKEND_ERROR_TEXTS, failed.code)
                ? backendErrorText(failed.code)
                : `Не удалось применить (HTTP ${requestError.status})`),
          );
        } else {
          setError(describeLoadError(requestError));
        }
        return;
      }
      // Запрос не транзакционный: 200 приходит и тогда, когда цель не была задета, —
      // причина лежит в `items[0]`.
      const item = Array.isArray(body?.items) ? body.items[0] : undefined;
      if (!item) {
        setError('Некорректный ответ сервера');
        return;
      }
      if (!item.ok) {
        setError(bulkItemError(item));
        return;
      }
      if (action === 'ban' && isPermanentBanLength(banLength)) triggerPermach();
      onApplied();
    } finally {
      invalidateReadCache();
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onClose={onClose}
      title={QUICK_TITLE[action]}
      confirmLabel={QUICK_CONFIRM[action]}
      tone={action === 'ban' ? 'destructive' : 'default'}
      size={action === 'ban' ? 'lg' : 'sm'}
      busy={busy}
      onConfirm={submit}
      body={
        <div className="space-y-3">
          <p>
            {target.name} — {QUICK_EXPLANATION[action]}
          </p>
          <FieldRow label="Причина" htmlFor={reasonId} required error={error}>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(event) => setReason(truncateReason(event.target.value))}
              maxLength={REASON_MAX_LENGTH}
              rows={3}
              invalid={error !== null}
            />
          </FieldRow>
          {action === 'ban' ? (
            <FieldRow label="Срок бана" htmlFor={lengthId}>
              <BanLengthField
                id={lengthId}
                value={banLength}
                onChange={setBanLength}
                canBanTemp={canBanTemp}
                canBanPerm={canBanPerm}
              />
            </FieldRow>
          ) : null}
          {action === 'ban' && isPermanentBanLength(banLength) ? (
            <div className="flex items-center gap-3 rounded-card border border-crit/60 bg-crit/10 px-4 py-3">
              <BanIcon className="size-6 shrink-0 text-crit" />
              <div className="min-w-0">
                <p className="text-sm font-semibold uppercase tracking-wide text-crit">Пермач</p>
                <p className="text-xs text-ink-3">Игрок не вернётся, пока бан не снимут вручную.</p>
              </div>
            </div>
          ) : null}
        </div>
      }
    />
  );
}
