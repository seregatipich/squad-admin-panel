'use client';

import {
  BANNED_NAME_ACTIONS,
  BANNED_NAME_MATCH_TYPES,
  BANNED_NAME_PATTERN_MAX,
  type BannedNameAction,
  type BannedNameMatchType,
  matchBannedName,
  validateBannedNamePattern,
} from '@squad/shared-config/banned-names';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  FieldRow,
  InlineBanner,
  Modal,
  Select,
  TextInput,
} from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';

/** A `NameRuleView` from `GET/POST/PATCH /banned-names` (moderation/types.rs:369). */
export interface BannedNameRule {
  id: number;
  pattern: string;
  mode: BannedNameMatchType;
  action: BannedNameAction;
  kick_message: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface BannedNameRuleFormState {
  pattern: string;
  match_type: BannedNameMatchType;
  action: BannedNameAction;
  reason: string;
  is_active: boolean;
}

const DEFAULT_FORM: BannedNameRuleFormState = {
  pattern: '',
  match_type: 'exact',
  action: 'kick',
  reason: '',
  is_active: true,
};

const MATCH_TYPE_LABELS: Record<BannedNameMatchType, string> = {
  exact: 'Точное',
  substring: 'Вхождение',
  regex: 'Regex',
};

const ACTION_LABELS: Record<BannedNameAction, string> = {
  kick: 'Кик',
  alert: 'Уведомление',
};

export interface BannedNameRuleModalProps {
  /** Whether the modal is rendered. Nothing is rendered (not even a hidden node) when false. */
  open: boolean;
  /** Rule id being edited; `null`/omitted means "create a new rule". */
  editingId?: number | null;
  /** Prefills the form when the modal opens — e.g. `{ pattern: nick, match_type: 'exact' }`. */
  initial?: Partial<BannedNameRuleFormState>;
  /**
   * Whether the viewer holds `mod:unban`. When `false`, editing a rule cannot lift it: the pattern,
   * match type and action (once `kick`) stay read-only and an active rule cannot be switched off,
   * because the API refuses those edits without `mod:unban`. Defaults to `true`; creating a rule is
   * never restricted.
   */
  canLift?: boolean;
  onClose: () => void;
  /** Called with the created/updated rule right after a successful save. */
  onSaved: (rule: BannedNameRule) => void;
}

/**
 * Russian text for a `validateBannedNamePattern` error code; a regex compiler
 * message is shown as is.
 */
function describePatternError(error: string): string {
  if (error === 'pattern_unsafe_regex') {
    return 'выражение может зависнуть на подобранном нике: повторяемая группа с квантификатором или «|», больше трёх «*»/«+» по пересекающимся символам или слишком много «?» и «|» — упростите его';
  }
  return error;
}

/**
 * Prefillable create/edit modal for a `banned_name_rules` row, reused by the quick-add entry points (player card, live roster,
 * chat viewers) that open it pre-seeded with a nickname.
 *
 * Построено на примитиве `Modal` (нативный `<dialog>`: ловушка фокуса, верхний слой, Escape). Escape разрешён: форма короткая.
 */
export function BannedNameRuleModal({
  open,
  editingId = null,
  initial,
  canLift = true,
  onClose,
  onSaved,
}: BannedNameRuleModalProps) {
  const [form, setForm] = useState<BannedNameRuleFormState>({ ...DEFAULT_FORM, ...initial });
  const [testNick, setTestNick] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const formId = useId();
  const patternInputId = useId();
  const testInputId = useId();
  const matchTypeId = useId();
  const actionId = useId();
  const reasonId = useId();

  // Re-seed the form only on the open transition: `initial`/`editingId` are read once per open so edits do not snap back on parent re-render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally omits `initial` — read once per open, see comment above
  useEffect(() => {
    if (!open) return;
    setForm({ ...DEFAULT_FORM, ...initial });
    setTestNick('');
    setError(null);
    setSubmitting(false);
  }, [open]);

  const trimmedPattern = form.pattern.trim();
  const patternValidation = useMemo(
    () => validateBannedNamePattern(trimmedPattern, form.match_type),
    [trimmedPattern, form.match_type],
  );
  const previewMatches = useMemo(() => {
    if (!trimmedPattern || testNick.length === 0) return null;
    return matchBannedName(trimmedPattern, form.match_type, testNick);
  }, [trimmedPattern, form.match_type, testNick]);

  if (!open) return null;

  const liftLocked = editingId !== null && !canLift;
  // Going from «Уведомление» to «Кик» only tightens the rule, so that one stays editable.
  const actionLocked = liftLocked && initial?.action !== 'alert';
  const activeLocked = liftLocked && initial?.is_active !== false;

  async function save() {
    if (!trimmedPattern) {
      setError('Паттерн не может быть пустым.');
      return;
    }
    if (!patternValidation.ok) {
      setError(`Некорректный паттерн: ${describePatternError(patternValidation.error)}`);
      return;
    }
    setSubmitting(true);
    setError(null);
    // CreateNameRule / UpdateNameRule (moderation/types.rs:391, 410): deny_unknown_fields.
    const payload = {
      mode: form.match_type,
      pattern: trimmedPattern,
      action: form.action,
      kick_message: form.reason.trim() ? form.reason.trim() : null,
      enabled: form.is_active,
    };
    try {
      const rule = await apiFetch<BannedNameRule>(
        editingId ? `/api/v1/banned-names/${editingId}` : '/api/v1/banned-names',
        { method: editingId ? 'PATCH' : 'POST', json: payload },
      );
      onSaved(rule);
    } catch (submitError) {
      if (submitError instanceof ApiError) {
        setError(
          submitError.errorCode() ??
            submitError.errorBody()?.message ??
            `HTTP ${submitError.status}`,
        );
      } else {
        setError((submitError as Error).message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const patternError =
    trimmedPattern !== '' && !patternValidation.ok
      ? describePatternError(patternValidation.error)
      : undefined;

  function handleClose() {
    if (submitting) return;
    onClose();
  }

  return (
    <Modal
      open
      onClose={handleClose}
      dismissible={!submitting}
      title={editingId ? 'Изменить правило' : 'Новое правило'}
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={handleClose} disabled={submitting}>
            Отмена
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            loading={submitting}
            disabled={!trimmedPattern || !patternValidation.ok}
          >
            {editingId ? 'Сохранить' : 'Добавить'}
          </Button>
        </>
      }
    >
      {/* Подтверждающая кнопка живёт в подвале окна и связана с формой атрибутом
          `form`: и клик по ней, и Enter в любом поле идут одним путём. */}
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-4"
      >
        <FieldRow label="Паттерн" htmlFor={patternInputId} error={patternError}>
          <TextInput
            id={patternInputId}
            value={form.pattern}
            maxLength={BANNED_NAME_PATTERN_MAX}
            invalid={patternError !== undefined}
            disabled={liftLocked}
            onChange={(e) => setForm((f) => ({ ...f, pattern: e.target.value }))}
            placeholder="напр. AdolfHitler или ^\\[ISIS\\]"
            className="font-mono"
          />
        </FieldRow>

        <div className="grid grid-cols-2 gap-3">
          <FieldRow label="Тип матчинга" htmlFor={matchTypeId}>
            <Select
              id={matchTypeId}
              value={form.match_type}
              disabled={liftLocked}
              onChange={(e) =>
                setForm((f) => ({ ...f, match_type: e.target.value as BannedNameMatchType }))
              }
            >
              {BANNED_NAME_MATCH_TYPES.map((t) => (
                <option key={t} value={t}>
                  {MATCH_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </FieldRow>
          <FieldRow label="Действие" htmlFor={actionId}>
            <Select
              id={actionId}
              value={form.action}
              disabled={actionLocked}
              onChange={(e) =>
                setForm((f) => ({ ...f, action: e.target.value as BannedNameAction }))
              }
            >
              {BANNED_NAME_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {ACTION_LABELS[a]}
                </option>
              ))}
            </Select>
          </FieldRow>
        </div>

        {liftLocked ? <p className="text-xs text-ink-3">Нужно право на разбан</p> : null}

        <FieldRow
          label="Сообщение при кике"
          htmlFor={reasonId}
          hint="Необязательно, до 200 символов."
        >
          <TextInput
            id={reasonId}
            value={form.reason}
            maxLength={200}
            onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
          />
        </FieldRow>

        <Checkbox
          label="Активно"
          checked={form.is_active}
          disabled={activeLocked}
          onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
        />

        <Card padding="sm" className="space-y-2">
          <FieldRow label="Проверить ник против правила" htmlFor={testInputId}>
            <TextInput
              id={testInputId}
              value={testNick}
              onChange={(e) => setTestNick(e.target.value)}
              placeholder="Введите тестовый ник"
            />
          </FieldRow>
          {previewMatches === null ? (
            <p className="text-xs text-ink-3">
              Введите паттерн и тестовый ник, чтобы увидеть результат.
            </p>
          ) : previewMatches ? (
            <p className="text-xs text-crit">Совпадение — ник будет заблокирован.</p>
          ) : (
            <p className="text-xs text-good">Нет совпадения — ник пройдёт.</p>
          )}
        </Card>

        {error ? (
          <InlineBanner tone="crit" title="Не удалось сохранить правило" description={error} />
        ) : null}
      </form>
    </Modal>
  );
}

/**
 * Self-contained «Забанить ник» button for surfaces that only *create* a rule from a nickname (live roster, chat viewers): hidden
 * unless `canBan` is set; callers pass the Squad `ban` permission together with `mod:ban_perm` (a nick rule never expires). Opens {@link BannedNameRuleModal} prefilled with `pattern: nick, match_type: 'exact'`.
 *
 * `className` полностью заменяет оформление: кнопка встраивается в чужие строки, и вид задаёт вмещающая строка; штатное — `Button size="sm"`.
 */
export function BanNickButton({
  nick,
  canBan,
  className,
  onSaved,
}: {
  nick: string;
  canBan: boolean;
  className?: string;
  onSaved?: (rule: BannedNameRule) => void;
}) {
  const [open, setOpen] = useState(false);

  if (!canBan) return null;

  const label = `Забанить ник «${nick}»`;
  const trigger = className ? (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() => setOpen(true)}
      className={className}
    >
      Забанить ник
    </button>
  ) : (
    <Button size="sm" title={label} aria-label={label} onClick={() => setOpen(true)}>
      Забанить ник
    </Button>
  );

  return (
    <>
      {trigger}
      <BannedNameRuleModal
        open={open}
        initial={{ pattern: nick, match_type: 'exact' }}
        onClose={() => setOpen(false)}
        onSaved={(rule) => {
          setOpen(false);
          onSaved?.(rule);
        }}
      />
    </>
  );
}
