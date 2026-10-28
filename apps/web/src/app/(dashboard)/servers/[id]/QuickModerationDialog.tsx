'use client';
import { useEffect, useId, useMemo, useState } from 'react';
import { BAN_LENGTHS, BanLengthField, isBanLengthValid } from '@/components/BanLengthField';
import { type BulkModerationTarget, TARGET_ERROR_LABEL } from '@/components/BulkModerationModal';
import { TemplatePicker } from '@/components/TemplatePicker';
import { AlertDialog, BanIcon, ButtonLink, Checkbox, FieldRow, Textarea } from '@/components/ui';
import { ApiError, ApiResponseError, apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { type MessageTemplate, pickableTemplates } from '@/lib/messageTemplates';
import { triggerPermach } from '@/lib/permach';
import { invalidateReadCache } from '@/lib/read-cache';
import { useApiResource } from '@/lib/use-polled-resource';

type QuickAction = 'warn' | 'kick' | 'ban';

export interface QuickRequest {
  action: QuickAction;
  target: BulkModerationTarget;
  banSubject?: BanSubject;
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
  ban: 'Игрок будет отключён и не сможет зайти до конца срока бана.',
};

/**
 * К чему привязан бан: EOS и Steam идут через `AdminBan` в
 * `Bans.cfg` на выбранный срок; ник и IP в `Bans.cfg` не ложатся, поэтому
 * работают как правила `banned_*_rules` + кик при каждом заходе — «до смены
 * ника» / «до смены IP». Виды можно отметить сразу несколько: на каждый
 * выбранный уходит своё действие в журнале.
 */
export const BAN_SUBJECT_OPTIONS = [
  { value: 'eos', label: 'EOS ID' },
  { value: 'steam', label: 'Steam ID' },
  { value: 'nick', label: 'Ник (до смены ника)' },
  { value: 'ip', label: 'IP-адрес (до смены IP)' },
] as const;
export type BanSubject = (typeof BAN_SUBJECT_OPTIONS)[number]['value'];

/** Бан-правило действует без срока: срок в `Bans.cfg` применим только к EOS/Steam. */
const isRuleBanSubject = (subject: BanSubject) => subject === 'nick' || subject === 'ip';

const isPermanentBanLength = (banLength: string) =>
  BAN_LENGTHS.some((entry) => entry.permanent && entry.value === banLength);

interface BulkResponse {
  applied: number;
  failed: number;
  results: Array<{
    player_id: string;
    status: 'applied' | 'failed';
    error?: string;
    detail?: string;
  }>;
}

export { quickAbilities } from './quick-abilities';

const REASON_MAX_LENGTH = 300;

/**
 * Обрезает текст шаблона до {@link REASON_MAX_LENGTH} единиц UTF-16, не разрывая
 * суррогатную пару: обрезанная половина эмодзи — битый символ в журнале. Лимит
 * остаётся в единицах UTF-16, потому что именно их считают `maxLength` поля и
 * схема API.
 *
 * @param text Текст шаблона после подстановки.
 */
export function truncateReason(text: string): string {
  const cut = text.slice(0, REASON_MAX_LENGTH);
  const last = cut.charCodeAt(cut.length - 1);
  const endsInHighSurrogate = last >= 0xd800 && last <= 0xdbff;
  return endsInHighSurrogate ? cut.slice(0, -1) : cut;
}

const REQUEST_ERROR_LABEL: Record<string, string> = {
  forbidden: 'Недостаточно прав для этого действия',
  server_not_found: 'Сервер не найден',
};

/**
 * Одиночное действие модерации из строки ростера (предупреждение, кик, бан).
 *
 * Ходит в тот же `POST /api/v1/moderation-actions/bulk`, что и массовое окно, со списком из одной
 * цели: этот путь охраняется ключами `mod:*`, которые есть у страницы, тогда как одиночный
 * `POST /api/v1/players/:id/moderation-actions` требует squad-права `kick`/`ban`. В аудите такое
 * действие пишется как `moderation.bulk_action` с `bulk_size=1`, а клиент шлёт
 * `confirm_bulk: true`. Челленджа с количеством целей нет — он охраняет массовый бан; здесь
 * достаточно подтверждения и обязательной причины.
 */
export function QuickModerationDialog({
  serverId,
  serverName,
  request,
  permissions,
  onClose,
  onApplied,
}: {
  serverId: string;
  /** Название сервера для подстановки `{server}` в шаблонах; без него маркер остаётся как есть. */
  serverName?: string;
  request: QuickRequest | null;
  permissions: readonly string[];
  onClose: () => void;
  onApplied: () => void;
}) {
  const [reason, setReason] = useState('');
  const [banLength, setBanLength] = useState('');
  const [banSubjects, setBanSubjects] = useState<Set<BanSubject>>(new Set(['eos']));
  const [error, setError] = useState<string | null>(null);
  // Часть видов бана прошла, часть нет: окно остаётся с предупреждением, а повторная отправка
  // закрыта, чтобы прошедший вид не применился второй раз.
  const [partiallyApplied, setPartiallyApplied] = useState(false);
  const [busy, setBusy] = useState(false);
  // Шаблоны подгружаются один раз на открытие окна и являются необязательным
  // украшением: при ошибке (или не-массиве: ошибка прокси, устаревший бэкенд)
  // список остаётся пустым, а поле причины работает.
  const templatesBody = useApiResource<MessageTemplate[]>(
    request ? '/api/v1/message-templates' : null,
  ).data;
  const templates = Array.isArray(templatesBody) ? templatesBody : [];
  const reasonId = useId();
  const lengthId = useId();

  const canBanTemp = permissions.includes('mod:ban_temp');
  const canBanPerm = permissions.includes('mod:ban_perm');
  // Правило по нику или IP действует без срока, поэтому его видят только с правом на пермач.
  const banSubjectOptions = BAN_SUBJECT_OPTIONS.filter(
    (entry) => canBanPerm || !isRuleBanSubject(entry.value),
  );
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
    const requestedSubject = request?.banSubject ?? 'eos';
    setBanSubjects(
      new Set([!canBanPerm && isRuleBanSubject(requestedSubject) ? 'eos' : requestedSubject]),
    );
    setError(null);
    setPartiallyApplied(false);
    // banSubject в deps — примитив: пока окно открыто, его значение не
    // меняется, и набранные отметки не перетираются пересозданием request.
  }, [open, banLengths, canBanPerm, request?.banSubject]);

  if (!request) return null;

  const { action, target } = request;
  const subjects = action === 'ban' ? [...banSubjects] : [];
  const hasRuleSubject = subjects.some(isRuleBanSubject);
  const hasAccountSubject = subjects.some((subject) => !isRuleBanSubject(subject));

  async function submit() {
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      setError('Укажите причину — она попадёт в карточку игрока и в журнал действий.');
      return;
    }
    if (action === 'ban' && subjects.length === 0) {
      setError('Отметьте хотя бы один вид бана.');
      return;
    }
    // «Свой срок» с пустым числом сериализуется в '', а с нулём — в '0h', который
    // API читает как «навсегда»: оба случая отсекаем здесь, на русском.
    if (action === 'ban' && hasAccountSubject && !isBanLengthValid(banLength)) {
      setError('Укажите срок бана — число больше нуля и единицу (часов, дней, недель).');
      return;
    }
    setBusy(true);
    setError(null);
    // Карточки игроков кэшируют чтения на 30 с: сбрасываем кэш до запроса и
    // после него, иначе чтение посреди действия показало бы состояние «до».
    invalidateReadCache();
    try {
      const subjectsToApply = action === 'ban' ? subjects : (['account'] as const);
      const failures: string[] = [];
      let permachApplied = false;
      for (const subject of subjectsToApply) {
        let body: BulkResponse | null;
        try {
          body = await apiFetch<BulkResponse>('/api/v1/moderation-actions/bulk', {
            method: 'POST',
            json: {
              server_id: serverId,
              action_type: action,
              player_ids: [target.playerId],
              reason: trimmed,
              ban_length: action === 'ban' ? banLength : '0',
              ban_subject: subject,
              confirm_bulk: true,
            },
          });
        } catch (requestError) {
          if (requestError instanceof ApiError) {
            const failed = requestError.jsonBody<{ error?: string }>() ?? {};
            failures.push(
              REQUEST_ERROR_LABEL[failed.error ?? ''] ??
                `Не удалось применить (HTTP ${requestError.status})`,
            );
            continue;
          }
          if (requestError instanceof ApiResponseError) {
            body = null;
          } else {
            // Сеть оборвалась на одном виде бана — предыдущие уже применены,
            // поэтому цикл продолжается, а не прерывается до `onApplied`.
            failures.push(describeLoadError(requestError));
            continue;
          }
        }
        // Запрос не транзакционный: 200 приходит и тогда, когда единственная
        // цель не была задета, — причина лежит в `results[0].error`.
        if (!Array.isArray(body?.results)) {
          failures.push('Некорректный ответ сервера');
          continue;
        }
        const failure = body.results.find((row) => row.status === 'failed');
        if (
          !failure &&
          action === 'ban' &&
          subject !== 'account' &&
          !isRuleBanSubject(subject) &&
          isPermanentBanLength(banLength) &&
          body.results.some((row) => row.status === 'applied')
        ) {
          permachApplied = true;
        }
        if (failure) {
          const label =
            TARGET_ERROR_LABEL[failure.error ?? ''] ?? failure.error ?? 'Не удалось применить';
          const subjectLabel = BAN_SUBJECT_OPTIONS.find((o) => o.value === subject)?.label;
          failures.push(
            `${subjectLabel ? `${subjectLabel}: ` : ''}${failure.detail ? `${label} (${failure.detail})` : label}`,
          );
        }
      }
      if (permachApplied) triggerPermach();
      if (failures.length === subjectsToApply.length) {
        setError(failures.join(' '));
        return;
      }
      if (failures.length > 0) {
        setError(`Часть видов не применилась: ${failures.join(' ')}`);
        setPartiallyApplied(true);
        return;
      }
      onApplied();
    } catch (submitError) {
      setError((submitError as Error).message);
    } finally {
      invalidateReadCache();
      setBusy(false);
    }
  }

  // Применённое уже изменило журнал и список: закрытие окна после частичного успеха обновляет их.
  const dismiss = partiallyApplied ? onApplied : onClose;

  return (
    <AlertDialog
      open={open}
      onClose={dismiss}
      title={QUICK_TITLE[action]}
      confirmLabel={partiallyApplied ? 'Закрыть' : QUICK_CONFIRM[action]}
      tone={action === 'ban' && !partiallyApplied ? 'destructive' : 'default'}
      size={action === 'ban' ? 'lg' : 'sm'}
      busy={busy}
      onConfirm={partiallyApplied ? dismiss : submit}
      body={
        <div className="space-y-3">
          <p>
            {target.name} — {QUICK_EXPLANATION[action]}
          </p>
          <FieldRow label="Причина" htmlFor={reasonId} required error={error}>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={REASON_MAX_LENGTH}
              rows={3}
              invalid={error !== null}
            />
          </FieldRow>
          {pickableTemplates(templates).length > 0 ? (
            <TemplatePicker
              templates={templates}
              context={{ player: target.name, ...(serverName ? { server: serverName } : {}) }}
              onSelect={(text) => setReason(truncateReason(text))}
            />
          ) : null}
          <p className="text-right">
            <ButtonLink
              variant="secondary"
              size="sm"
              href="/settings/message-templates"
              target="_blank"
            >
              Создать шаблон
            </ButtonLink>
          </p>
          {action === 'ban' ? (
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-ink-2">Что банить</legend>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {banSubjectOptions.map((entry) => (
                  <Checkbox
                    key={entry.value}
                    label={entry.label}
                    checked={banSubjects.has(entry.value)}
                    onChange={() =>
                      setBanSubjects((current) => {
                        const next = new Set(current);
                        if (next.has(entry.value)) next.delete(entry.value);
                        else next.add(entry.value);
                        return next;
                      })
                    }
                  />
                ))}
              </div>
              {hasRuleSubject ? (
                <p className="text-2xs text-ink-3">
                  Бан по нику и по IP действует до смены ника/IP — срок на него не распространяется.
                  Срок ниже применяется к банам по EOS и Steam.
                </p>
              ) : null}
            </fieldset>
          ) : null}
          {action === 'ban' && (hasAccountSubject || !hasRuleSubject) ? (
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
          {action === 'ban' && hasAccountSubject && isPermanentBanLength(banLength) ? (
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
