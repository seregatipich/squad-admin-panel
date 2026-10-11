'use client';
import { useEffect, useId, useMemo, useState } from 'react';
import { BAN_LENGTHS, BanLengthField, isBanLengthValid } from '@/components/BanLengthField';
import { type BulkModerationTarget, TARGET_ERROR_LABEL } from '@/components/BulkModerationModal';
import { TemplatePicker } from '@/components/TemplatePicker';
import { AlertDialog, ButtonLink, Checkbox, FieldRow, Textarea } from '@/components/ui';
import { ApiError, ApiResponseError, apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { type MessageTemplate, pickableTemplates } from '@/lib/messageTemplates';
import { invalidateReadCache } from '@/lib/read-cache';

/** Действие модерации над одним игроком прямо из строки ростера. */
type QuickAction = 'warn' | 'kick' | 'ban';

export interface QuickRequest {
  action: QuickAction;
  target: BulkModerationTarget;
  /** Предвыбранный вид бана (карточка открывает окно сразу с «ником»). */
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
 * К чему привязан бан (BANIP-1): EOS и Steam идут через `AdminBan` в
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

/** Какие быстрые действия доступны обладателю этих `mod:*` ключей. */
export function quickAbilities(permissions: readonly string[]) {
  return {
    warn: permissions.includes('mod:warn'),
    kick: permissions.includes('mod:kick'),
    ban: permissions.includes('mod:ban_temp') || permissions.includes('mod:ban_perm'),
  };
}

/** Максимальная длина причины — как у `reason` в схеме API (UTF-16 единицы). */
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

/** Русские подписи ошибок уровня запроса; всё остальное — общий текст с кодом HTTP. */
const REQUEST_ERROR_LABEL: Record<string, string> = {
  forbidden: 'Недостаточно прав для этого действия',
  server_not_found: 'Сервер не найден',
};

/**
 * Одиночное действие модерации из строки ростера (предупреждение, кик, бан).
 *
 * Ходит в тот же `POST /api/v1/moderation-actions/bulk`, что и массовое окно,
 * со списком из одной цели, — сознательно: этот путь охраняется ключами `mod:*`,
 * которые есть у страницы, тогда как одиночный `POST /api/v1/players/:id/moderation-actions`
 * требует squad-права `kick`/`ban`. Из-за этого в журнале аудита такое действие
 * записывается как `moderation.bulk_action` с `bulk_size=1`, а клиент шлёт
 * `confirm_bulk: true` как серверную половину подтверждения. Челленджа с количеством целей тут
 * нет — он охраняет массовый бан, где ошибка стоит десятков игроков; здесь
 * достаточно подтверждения и обязательной причины, которую всё равно требует
 * схема запроса.
 */
export function QuickModerationDialog({
  serverId,
  request,
  permissions,
  onClose,
  onApplied,
}: {
  serverId: string;
  /** `null`, пока окно закрыто. */
  request: QuickRequest | null;
  permissions: readonly string[];
  onClose: () => void;
  onApplied: () => void;
}) {
  const [reason, setReason] = useState('');
  const [banLength, setBanLength] = useState('');
  const [banSubjects, setBanSubjects] = useState<Set<BanSubject>>(new Set(['eos']));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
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
    setBanSubjects(new Set([request?.banSubject ?? 'eos']));
    setError(null);
    // banSubject в deps — примитив: пока окно открыто, его значение не
    // меняется, и набранные отметки не перетираются пересозданием request.
  }, [open, banLengths, request?.banSubject]);

  // Шаблоны подгружаются один раз на открытие окна и являются необязательным
  // украшением: при ошибке список остаётся пустым, а поле причины работает.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await apiFetch<MessageTemplate[]>('/api/v1/message-templates');
        // Ответ не всегда массив (ошибка прокси, устаревший бэкенд): кривое
        // тело не должно уронить окно — шаблоны просто не появятся.
        if (!cancelled) setTemplates(Array.isArray(list) ? list : []);
      } catch {
        if (!cancelled) setTemplates([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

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
      // Видов бана может быть отмечено несколько: на каждый уходит свой
      // запрос — и своё действие в журнале модерации.
      const subjectsToApply = action === 'ban' ? subjects : (['account'] as const);
      const failures: string[] = [];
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
        if (failure) {
          const label =
            TARGET_ERROR_LABEL[failure.error ?? ''] ?? failure.error ?? 'Не удалось применить';
          const subjectLabel = BAN_SUBJECT_OPTIONS.find((o) => o.value === subject)?.label;
          failures.push(
            `${subjectLabel ? `${subjectLabel}: ` : ''}${failure.detail ? `${label} (${failure.detail})` : label}`,
          );
        }
      }
      if (failures.length === subjectsToApply.length) {
        // Провалились все выбранные виды — действия не применились вовсе.
        setError(failures.join(' '));
        return;
      }
      if (failures.length > 0) {
        setError(`Часть видов не применилась: ${failures.join(' ')}`);
      }
      onApplied();
    } catch (submitError) {
      setError((submitError as Error).message);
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
      cancelLabel="Отмена"
      tone={action === 'ban' ? 'destructive' : 'default'}
      busy={busy}
      onConfirm={submit}
      body={
        <div className="space-y-3">
          <p>
            {target.name} — {QUICK_EXPLANATION[action]}
          </p>
          {pickableTemplates(templates).length > 0 ? (
            <TemplatePicker
              templates={templates}
              context={{ player: target.name }}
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
          {action === 'ban' ? (
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-ink-2">Что банить</legend>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {BAN_SUBJECT_OPTIONS.map((entry) => (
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
        </div>
      }
    />
  );
}
