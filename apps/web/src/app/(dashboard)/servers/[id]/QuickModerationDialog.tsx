'use client';
import { useEffect, useId, useMemo, useState } from 'react';
import { BAN_LENGTHS, BanLengthField } from '@/components/BanLengthField';
import { type BulkModerationTarget, TARGET_ERROR_LABEL } from '@/components/BulkModerationModal';
import { TemplatePicker } from '@/components/TemplatePicker';
import { AlertDialog, BanIcon, ButtonLink, Checkbox, FieldRow, Textarea } from '@/components/ui';
import { ApiError, ApiResponseError, apiFetch } from '@/lib/api';
import { type MessageTemplate, pickableTemplates } from '@/lib/messageTemplates';

/** Действие модерации над одним игроком прямо из строки ростера. */
export type QuickAction = 'warn' | 'kick' | 'ban';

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

/** Сериализованное значение срока «Навсегда» (`BAN_LENGTHS`). */
const PERMANENT_BAN = '0';

/**
 * Рингтон «пермача»: `<audio volume>` выше 1.0 не поднять, поэтому
 * громкость выжимается цепочкой Web Audio — источник → GainNode 4x →
 * компрессор-лимитер (обрезает пики, чтобы не было хрипа) → выход.
 * Файл остаётся исходным, форматировать ничего не нужно.
 */
function playPermach() {
  const audio = new Audio('/audio/permach.m4a');
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (AudioCtx) {
    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(audio);
      const gain = ctx.createGain();
      gain.gain.value = 4;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -3;
      comp.knee.value = 0;
      comp.ratio.value = 20;
      comp.attack.value = 0.001;
      comp.release.value = 0.1;
      source.connect(gain);
      gain.connect(comp);
      comp.connect(ctx.destination);
    } catch {
      // Web Audio недоступен — играем обычным <audio> на максимуме.
      audio.volume = 1;
    }
  }
  void audio.play().catch(() => {
    // Автоплей заблокирован политикой браузера — звук просто не играет.
  });
}

/** Длительность рингтона ~2.1 с: класс на <body> гоняет
    `permach-shake` из globals.css ровно столько же. */
function triggerPermachShake() {
  document.body.classList.add('permach-shake');
  window.setTimeout(() => document.body.classList.remove('permach-shake'), 2100);
}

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

/* Плитки видов бана: у каждого вида свой цвет — выбранный вид читается
   по тону задолго до чтения подписи. Штриховка (`hatch`) берёт цвет из
   text-* плитки (currentColor), поэтому одна утилита красится под любой тон. */
const SUBJECT_TILE: Record<BanSubject, { on: string; dot: string }> = {
  eos: { on: 'border-accent bg-accent/15 text-accent-ink hatch', dot: 'bg-accent' },
  steam: { on: 'border-sky-400/80 bg-sky-400/10 text-sky-300 hatch', dot: 'bg-sky-400' },
  nick: { on: 'border-purple-400/80 bg-purple-400/10 text-purple-300 hatch', dot: 'bg-purple-400' },
  ip: { on: 'border-teal-500/80 bg-teal-500/10 text-teal-500 hatch', dot: 'bg-teal-500' },
};
const SUBJECT_TILE_OFF =
  'border-line bg-transparent text-ink-3 hover:border-line-2 hover:text-ink-2';

/* Быстрые причины: типовые формулировки в один клик — оператор не набирает
   «тимкиллы» двадцатый раз за смену. Чип заполняет поле причины целиком. */
const REASON_PRESETS = [
  'Читы',
  'Тимкиллы',
  'Оскорбления',
  'Грифинг',
  'Обход бана',
  'Спам в чат',
] as const;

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
  serverName,
  request,
  permissions,
  onClose,
  onApplied,
}: {
  serverId: string;
  /** Название сервера для подстановки `{server}` в шаблонах. */
  serverName?: string;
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
  const [templatesOpen, setTemplatesOpen] = useState(false);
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
    setTemplatesOpen(false);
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
    // «Свой срок» с пустым числом сериализуется в '' — серверный regex
    // его не примет, поэтому проверяем здесь, на русском.
    if (action === 'ban' && hasAccountSubject && banLength.trim().length === 0) {
      setError('Укажите срок бана — число и единицу (часов, дней, недель).');
      return;
    }
    // Пермач подтверждён — фраза и тряска идут вместе с запросом, как
    // аплодисменты приговору, а не при выборе срока на плитках.
    if (action === 'ban' && banLength === PERMANENT_BAN) {
      playPermach();
      triggerPermachShake();
    }
    setBusy(true);
    setError(null);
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
          if (requestError instanceof ApiResponseError) body = null;
          else throw requestError;
        }
        // Запрос не транзакционный: 200 приходит и тогда, когда единственная
        // цель не была задета, — причина лежит в `results[0].error`.
        if (!Array.isArray(body?.results)) throw new Error('Некорректный ответ сервера');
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
      // Бан — многошаговая форма (виды, срок, причина): ширина lg вдвое
      // больше стандартной sm, плитки срока укладываются в ряд без переносов.
      // Предупреждение тоже lg: шаблоны открыты сразу, окно должно вместить
      // список целиком без прокрутки самой формы.
      size={action === 'kick' ? 'sm' : 'lg'}
      busy={busy}
      onConfirm={submit}
      body={
        <div className="space-y-3">
          <p>
            {target.name} — {QUICK_EXPLANATION[action]}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {REASON_PRESETS.map((preset) => {
              const active = reason === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setReason(active ? '' : preset)}
                  className={`rounded-sm border px-2.5 py-1.5 text-sm transition-colors ${
                    active
                      ? 'border-accent bg-accent/15 text-accent-ink'
                      : 'border-line bg-raised text-ink-3 hover:border-line-2 hover:text-ink-2'
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
          <FieldRow label="Причина" htmlFor={reasonId} required error={error}>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={300}
              rows={3}
              invalid={error !== null}
            />
          </FieldRow>
          {/* В предупреждении шаблоны открыты сразу и в компактном виде:
              это самое частое действие, лишний клик на «Подставить из
              шаблона» только тормозит. У кика и бана блок остаётся
              свёрнутым — там список уводил поля под нижний край окна. */}
          {pickableTemplates(templates).length > 0 ? (
            <div className="rounded-card border border-line">
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                {action === 'warn' ? (
                  <span className="text-sm font-medium text-ink-2">
                    Шаблоны ({pickableTemplates(templates).length})
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-expanded={templatesOpen}
                    onClick={() => setTemplatesOpen((value) => !value)}
                    className="text-sm font-medium text-ink-2 transition-colors hover:text-ink"
                  >
                    {templatesOpen ? 'Скрыть шаблоны' : 'Подставить из шаблона'} (
                    {pickableTemplates(templates).length})
                  </button>
                )}
                <ButtonLink
                  variant="secondary"
                  size="sm"
                  href="/settings/message-templates"
                  target="_blank"
                >
                  Создать шаблон
                </ButtonLink>
              </div>
              {action === 'warn' || templatesOpen ? (
                <div className="border-t border-line p-3">
                  <TemplatePicker
                    compact={action === 'warn'}
                    templates={templates}
                    context={{ player: target.name, server: serverName }}
                    onSelect={(text) => {
                      setReason(text.slice(0, 300));
                      if (action !== 'warn') setTemplatesOpen(false);
                    }}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          {action === 'ban' ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-ink-2">Что банить</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {BAN_SUBJECT_OPTIONS.map((entry) => {
                  const checked = banSubjects.has(entry.value);
                  const tile = SUBJECT_TILE[entry.value];
                  return (
                    <Checkbox
                      key={entry.value}
                      label={
                        <span className="flex min-w-0 items-center gap-2 text-sm font-medium leading-snug">
                          <i
                            aria-hidden="true"
                            className={`size-2 shrink-0 rounded-[2px] ${checked ? tile.dot : 'bg-ink-4'}`}
                          />
                          <span className="min-w-0 break-words">{entry.label}</span>
                        </span>
                      }
                      checked={checked}
                      onChange={() =>
                        setBanSubjects((current) => {
                          const next = new Set(current);
                          if (next.has(entry.value)) next.delete(entry.value);
                          else next.add(entry.value);
                          return next;
                        })
                      }
                      className={`min-h-11 rounded-card border px-3 py-2.5 transition-colors ${checked ? tile.on : SUBJECT_TILE_OFF}`}
                    />
                  );
                })}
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
          {/* Выбран «Пермач» — предупреждающая плашка: бессрочный бан
              откатывается только вручную, лишнее внимание оператора
              здесь оправдано. Звук и тряска уходят по клику «Забанить». */}
          {action === 'ban' && banLength === PERMANENT_BAN ? (
            <div className="hatch-dense flex items-center gap-3 rounded-card border border-crit/60 bg-crit/10 px-4 py-3 text-crit">
              <BanIcon className="size-6 shrink-0 text-crit" />
              <div className="min-w-0">
                <p className="text-base font-semibold uppercase tracking-wide text-crit">Пермач</p>
                <p className="text-xs text-ink-3">Игрок не вернётся, пока бан не снимут вручную.</p>
              </div>
            </div>
          ) : null}
        </div>
      }
    />
  );
}
