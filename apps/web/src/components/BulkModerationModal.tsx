'use client';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  Button,
  FieldRow,
  InlineBanner,
  Modal,
  Select,
  Textarea,
  TextInput,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { describeApiError } from '@/lib/api-error-text';
import { type BulkItemResult, type BulkResponse, bulkModerate } from '@/lib/data/moderation';
import { backendErrorText } from '@/lib/error-texts';
import {
  BAN_LENGTHS,
  BanLengthField,
  banLengthMinutes,
  describeBanLength,
  isBanLengthValid,
} from './BanLengthField';

const REASON_MAX = 300;

export interface BulkModerationTarget {
  playerId: string;
  name: string;
}

type BulkActionType = 'warn' | 'kick' | 'ban';

const ACTION_LABEL: Record<BulkActionType, string> = {
  warn: 'Предупреждение',
  kick: 'Кик',
  ban: 'Бан',
};
/** Ban-length choices live in `BanLengthField`; this keeps old imports working. */

/**
 * Russian texts for `BulkItemResult.code` of `POST /moderation/bulk`, shared with the live-roster
 * quick-moderation dialog. An unknown code falls back to the shared text of `lib/error-texts`.
 */
export const TARGET_ERROR_LABEL: Record<string, string> = {
  not_found: 'Игрок не найден',
  invalid_player_id: 'Некорректный идентификатор игрока',
  forbidden: 'Недостаточно прав на этом сервере',
  command_failed: 'RCON не подтвердил команду',
  timeout: 'Сервер не ответил вовремя',
  unknown_rule: 'Неизвестное правило',
  invalid_args: 'Некорректный запрос',
};

/** One failed item, in Russian: the backend's English `message` is never shown. */
export function bulkItemError(item: Pick<BulkItemResult, 'code'>): string {
  return TARGET_ERROR_LABEL[item.code ?? ''] ?? backendErrorText(item.code);
}

/** Russian texts for the request-level error codes of `POST /moderation/bulk`. */
const REQUEST_ERROR_MESSAGES: Record<string, string> = {
  forbidden: 'Недостаточно прав для этого действия',
  not_found: 'Сервер не найден',
};

type Step = 'form' | 'confirm' | 'result';

/** Подпись шага в шапке окна: оператор всегда видит, где он и сколько осталось. */
const STEP_LABEL: Record<Step, string> = {
  form: 'Шаг 1 из 3 · Параметры',
  confirm: 'Шаг 2 из 3 · Подтверждение',
  result: 'Шаг 3 из 3 · Результат',
};

/**
 * Bulk warn/kick/ban over players picked from the live roster. `targets` is null while the modal is closed.
 *
 * Enforcement takes two steps: a form, then a confirmation screen listing every target; a ban also demands the operator type the
 * target count back (the client half of the server's `confirm_bulk`). The operation is not transactional, so the outcome is a modal
 * result screen with per-target failure reasons.
 *
 * Три экрана живут в одном окне, поэтому шаг назван в шапке. Пока в форме есть причина или идёт запрос, окно не закрывается ни Escape, ни кликом мимо панели.
 *
 * @param permissions - The caller's `mod:*` catalog keys (from
 *   `GET /api/v1/me`). Action types and ban durations the caller cannot use
 *   are not offered at all; the API enforces the same gate independently.
 */
export function BulkModerationModal({
  serverId,
  targets: pickedTargets,
  selfPlayerId = null,
  permissions,
  onOpenChange,
  onApplied,
}: {
  serverId: string;
  targets: BulkModerationTarget[] | null;
  /** The operator's own `players.id`: never part of a bulk action (the API answers `403 insufficient_rank`). */
  selfPlayerId?: string | null;
  permissions: readonly string[];
  onOpenChange: (open: boolean) => void;
  /** Called once a request came back applied, so the caller can refresh. */
  onApplied?: () => void;
}) {
  const canWarn = permissions.includes('mod:warn');
  const canKick = permissions.includes('mod:kick');
  const canBanTemp = permissions.includes('mod:ban_temp');
  const canBanPerm = permissions.includes('mod:ban_perm');
  const actionTypes: BulkActionType[] = [
    ...(canWarn ? (['warn'] as const) : []),
    ...(canKick ? (['kick'] as const) : []),
    ...(canBanTemp || canBanPerm ? (['ban'] as const) : []),
  ];
  const banLengths = BAN_LENGTHS.filter((entry) => (entry.permanent ? canBanPerm : canBanTemp));

  const [step, setStep] = useState<Step>('form');
  const defaultActionType: BulkActionType = actionTypes[0] ?? 'kick';
  const [actionType, setActionType] = useState<BulkActionType>(defaultActionType);
  const [reason, setReason] = useState('');
  // Never fall back to '0' (permanent): the fallback only applies when no
  // ban is offered, and it must not become the harshest option by accident.
  const defaultBanLength = banLengths[0]?.value ?? BAN_LENGTHS[0]?.value ?? '';
  const [banLength, setBanLength] = useState(defaultBanLength);
  const [challenge, setChallenge] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkResponse | null>(null);
  /**
   * The batch as it was at submit time. The caller clears its selection from
   * `onApplied`, so `targets` is already empty when the result screen renders
   * — without this snapshot the failure list would show bare uuids.
   */
  const [batch, setBatch] = useState<BulkModerationTarget[]>([]);
  const actionId = useId();
  const reasonId = useId();
  const lengthId = useId();
  const challengeId = useId();

  // Keyed on open/closed, never on the `targets` array identity: the caller
  // rebuilds that array on every render (the live-roster table re-renders once
  // a second), and resetting on identity would wipe whatever is being typed.
  const targets = useMemo(
    () =>
      pickedTargets && selfPlayerId !== null
        ? pickedTargets.filter((target) => target.playerId !== selfPlayerId)
        : pickedTargets,
    [pickedTargets, selfPlayerId],
  );
  const open = targets !== null;
  useEffect(() => {
    if (!open) return;
    setStep('form');
    setReason('');
    setChallenge('');
    setError(null);
    setResult(null);
    setBatch([]);
  }, [open]);

  // The caller's keys can arrive after mount (`/api/v1/me` races the roster), so the defaults are re-derived whenever they change.
  useEffect(() => {
    if (!open) return;
    setActionType(defaultActionType);
    setBanLength(defaultBanLength);
  }, [open, defaultActionType, defaultBanLength]);

  if (!targets) return null;

  const trimmedReason = reason.trim();
  // On the result screen the live selection is already gone — report on the
  // batch that was actually submitted.
  const shown = step === 'result' ? batch : targets;
  const targetCount = shown.length;
  // A ban is the only irreversible-in-practice action, so it carries the
  // extra "type the number back" challenge on top of the confirmation step.
  const challengeSatisfied = actionType !== 'ban' || challenge.trim() === String(targetCount);
  const banLengthInvalid = actionType === 'ban' && !isBanLengthValid(banLength);
  // Мягкие жесты закрытия разрешены, только когда терять нечего: на форме без
  // причины и на экране результата, который ничего не хранит.
  const dismissible =
    !busy && (step === 'result' || (step === 'form' && trimmedReason.length === 0));

  // Пока запрос в полёте, окно не закрывается: результат массового действия
  // иначе теряется, а само действие всё равно применяется.
  function close() {
    if (busy) return;
    onOpenChange(false);
  }

  async function submit() {
    if (busy || !targets) return;
    const submitting = targets;
    setBusy(true);
    setError(null);
    setBatch(submitting);
    try {
      const response = await bulkModerate({
        action: actionType,
        text: trimmedReason,
        targets: submitting.map((target) => ({ serverId, player: target.playerId })),
        durationMinutes: actionType === 'ban' ? banLengthMinutes(banLength) : null,
      });
      setResult(response);
      setStep('result');
      onApplied?.();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(describeApiError(err, REQUEST_ERROR_MESSAGES, 'Не удалось применить действие'));
      } else {
        setError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  const footer =
    actionTypes.length === 0 ? (
      <Button variant="secondary" onClick={close}>
        Закрыть окно
      </Button>
    ) : step === 'form' ? (
      <>
        <Button variant="secondary" onClick={close}>
          Отмена
        </Button>
        <Button
          variant="primary"
          disabled={trimmedReason.length === 0 || banLengthInvalid}
          onClick={() => setStep('confirm')}
        >
          Далее
        </Button>
      </>
    ) : step === 'confirm' ? (
      <>
        <Button variant="secondary" onClick={() => setStep('form')} disabled={busy}>
          Назад
        </Button>
        <Button
          // Критический цвет — только у бана: предупреждение и кик обратимы,
          // а бан на практике — нет (раздел 5 дизайн-системы).
          variant={actionType === 'ban' ? 'dangerSolid' : 'primary'}
          disabled={!challengeSatisfied}
          loading={busy}
          onClick={() => void submit()}
        >
          Подтвердить
        </Button>
      </>
    ) : (
      <Button variant="primary" onClick={close}>
        Готово
      </Button>
    );

  return (
    <Modal
      open
      onClose={close}
      title="Массовое действие"
      description={`Выбрано игроков: ${targetCount}`}
      closeLabel="Закрыть"
      dismissible={dismissible}
      footer={footer}
    >
      {actionTypes.length === 0 ? (
        <InlineBanner
          tone="warn"
          title="Нет прав на массовые действия модерации."
          description="Обратитесь к администратору за ключами mod:warn, mod:kick или mod:ban_*."
        />
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-ink-3">{STEP_LABEL[step]}</p>

          {step === 'form' ? (
            <>
              <FieldRow label="Действие" htmlFor={actionId}>
                <Select
                  id={actionId}
                  value={actionType}
                  onChange={(e) => setActionType(e.target.value as BulkActionType)}
                >
                  {actionTypes.map((value) => (
                    <option key={value} value={value}>
                      {ACTION_LABEL[value]}
                    </option>
                  ))}
                </Select>
              </FieldRow>

              {actionType === 'ban' ? (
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

              <FieldRow label="Причина" htmlFor={reasonId}>
                <Textarea
                  id={reasonId}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={REASON_MAX}
                  rows={3}
                  placeholder="Причина (обязательно)"
                />
              </FieldRow>
            </>
          ) : step === 'confirm' ? (
            <>
              <p className="text-[13px] font-semibold text-ink">Подтвердите массовое действие</p>
              <p className="text-xs text-ink-3">
                {ACTION_LABEL[actionType]}
                {actionType === 'ban' ? ` · ${describeBanLength(banLength)}` : ''} · {targetCount}{' '}
                игроков · «{trimmedReason}»
              </p>
              <ul className="max-h-40 overflow-y-auto rounded-ctl border border-line bg-raised p-2 text-xs text-ink-2">
                {targets.map((target) => (
                  <li key={target.playerId}>{target.name}</li>
                ))}
              </ul>

              {actionType === 'ban' ? (
                <FieldRow
                  label="Введите количество целей"
                  htmlFor={challengeId}
                  hint="Барьер против случайного массового бана: число нужно набрать вручную."
                >
                  <TextInput
                    id={challengeId}
                    value={challenge}
                    onChange={(e) => setChallenge(e.target.value)}
                    inputMode="numeric"
                    placeholder={String(targetCount)}
                  />
                </FieldRow>
              ) : null}

              {error ? (
                <InlineBanner tone="crit" title="Не удалось применить" description={error} />
              ) : null}
            </>
          ) : (
            <>
              <p className="text-[13px] text-ink">
                Применено: {result?.succeeded ?? 0} · Ошибок: {result?.failed ?? 0}
              </p>
              {result && result.failed > 0 ? (
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-ctl border border-line bg-raised p-2 text-xs text-ink-2">
                  {result.items
                    .filter((row) => !row.ok)
                    .map((row) => (
                      <li key={row.index}>
                        {shown[row.index]?.name ?? `#${row.index + 1}`} — {bulkItemError(row)}
                      </li>
                    ))}
                </ul>
              ) : null}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
