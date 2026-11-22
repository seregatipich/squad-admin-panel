'use client';

import type { ReactNode } from 'react';
import { splitErrorCode } from './error-code';
import { CloseIcon, WarningIcon } from './icons';

/** Состояние системы, о котором сообщает полоса. */
export type InlineBannerTone = 'info' | 'good' | 'warn' | 'crit';

const TONE_SURFACE: Record<InlineBannerTone, string> = {
  info: 'border-accent/30 bg-accent-dim',
  good: 'border-good/30 bg-good/10',
  warn: 'border-warn/30 bg-warn/10',
  crit: 'border-crit/30 bg-crit/10',
};

const TONE_MARK: Record<InlineBannerTone, string> = {
  info: 'text-accent',
  good: 'text-good',
  warn: 'text-warn',
  crit: 'text-crit',
};

/* «Никогда только цветом»: значок дублирует тон для тех, кто различает
   оттенки хуже монитора. */
const TONE_GLYPH: Record<InlineBannerTone, ReactNode> = {
  info: <span className="mt-1.5 block size-1.5 rounded-full bg-current" />,
  good: <span className="mt-1.5 block size-1.5 rounded-full bg-current" />,
  warn: <WarningIcon className="mt-0.5 size-3.5" />,
  crit: <WarningIcon className="mt-0.5 size-3.5" />,
};

/**
 * `info` и `good` объявляются вежливо, `warn` и `crit` — немедленно.
 *
 * `role="status"` ждёт паузы в речи, `role="alert"` перебивает — а предупреждение и ошибка
 * (действие не выполнилось) требуют именно этого.
 */
const TONE_ROLE: Record<InlineBannerTone, 'status' | 'alert'> = {
  info: 'status',
  good: 'status',
  warn: 'alert',
  crit: 'alert',
};

/**
 * Кнопка закрытия существует только в паре с подписью.
 *
 * Значок «✕» не даёт доступного имени, а перевести его внутри примитива нельзя, поэтому
 * пару навязывает тип: оба поля или ни одного.
 */
type DismissProps =
  | { onDismiss: () => void; dismissLabel: string }
  | { onDismiss?: undefined; dismissLabel?: undefined };

/**
 * Полоса-сообщение внутри страницы: статус, предупреждение или ошибка рядом с
 * тем содержимым, к которому она относится.
 *
 * Тон задаёт не только цвет рамки и приглушённый фон, но и роль в дереве
 * доступности — см. {@link TONE_ROLE}. Ошибка запроса показывается как
 * `tone="crit"` с действием «Повторить».
 *
 * @param tone Состояние системы.
 * @param title Главная строка сообщения.
 * @param description Подробности: что произошло и что делать.
 * @param action Кнопка действия, например «Повторить».
 * @param code Технический код («HTTP 409»): мелко моноширинным справа, не в тексте причины.
 *   У `warn` и `crit` код из строкового описания или заголовка отделяется сам (спека §1.6).
 * @param onDismiss Обработчик закрытия; передаётся вместе с `dismissLabel`.
 * @param dismissLabel Доступное имя кнопки закрытия.
 */
export function InlineBanner({
  tone,
  title,
  description,
  action,
  code,
  onDismiss,
  dismissLabel,
}: {
  tone: InlineBannerTone;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  code?: string;
} & DismissProps) {
  let shownTitle = title;
  let shownDescription = description;
  let shownCode = code ?? null;
  if (tone === 'warn' || tone === 'crit') {
    if (typeof description === 'string') {
      const split = splitErrorCode(description);
      shownDescription = split.reason || undefined;
      shownCode ??= split.code;
    }
    if (typeof title === 'string') {
      const split = splitErrorCode(title);
      if (split.reason) shownTitle = split.reason;
      shownCode ??= split.code;
    }
  }
  return (
    <div
      role={TONE_ROLE[tone]}
      className={`flex items-start gap-3 rounded-card border p-3 ${TONE_SURFACE[tone]}`}
    >
      <span aria-hidden="true" className={`text-[13px] leading-5 ${TONE_MARK[tone]}`}>
        {TONE_GLYPH[tone]}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium">{shownTitle}</p>
        {shownDescription && <div className="mt-1 text-xs text-ink-3">{shownDescription}</div>}
      </div>
      {shownCode && (
        <span
          data-slot="error-code"
          title={shownCode}
          className="shrink-0 self-center font-mono text-[11px] text-ink-4"
        >
          {shownCode}
        </span>
      )}
      {action && <div className="shrink-0">{action}</div>}
      {onDismiss && (
        <button
          type="button"
          aria-label={dismissLabel}
          onClick={onDismiss}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-ctl text-ink-3 transition-colors duration-150 hover:bg-raised hover:text-ink"
        >
          <CloseIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
}
