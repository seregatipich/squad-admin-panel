'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';

/**
 * Карточка формы настроек — шаблон «Форма настроек» (спека редизайна §1.5).
 *
 * Заголовок 13px и одна строка пояснения; длинное объяснение — в `help` («Как это работает»,
 * свёрнуто). Строки — {@link SettingRow}. Одна кнопка «Сохранить» на карточку, в подвале справа.
 *
 * @param title Название раздела.
 * @param description Одна строка о том, что здесь настраивается.
 * @param help Длинное объяснение под заголовком, свёрнутое в `<details>`.
 * @param helpLabel Подпись свёрнутого объяснения, например «Как это работает».
 * @param footer Кнопки подвала (обычно [Отмена] [Сохранить]).
 * @param danger Опасная зона: красная рамка; ставится последней на странице.
 */
export function SettingsCard({
  title,
  description,
  help,
  helpLabel,
  footer,
  danger = false,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  help?: ReactNode;
  helpLabel?: string;
  footer?: ReactNode;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`rounded-card border bg-surface ${danger ? 'border-crit/45' : 'border-line'}`}
    >
      <header className="border-b border-line px-4 py-3">
        <h2 className={`text-[13px] font-medium ${danger ? 'text-crit-ink' : 'text-ink'}`}>
          {title}
        </h2>
        {description && <p className="mt-0.5 text-xs text-ink-3">{description}</p>}
        {help && helpLabel && (
          <details className="mt-1.5 text-xs text-ink-3">
            <summary className="cursor-pointer text-accent pointer-coarse:py-3">
              {helpLabel}
            </summary>
            <div className="mt-1.5 space-y-1.5">{help}</div>
          </details>
        )}
      </header>
      <div className="divide-y divide-line">{children}</div>
      {footer && (
        <footer className="flex justify-end gap-2 border-t border-line px-4 py-3">{footer}</footer>
      )}
    </section>
  );
}

/**
 * Строка настройки (спека §1.5): подпись и пояснение слева, контрол справа; на телефоне —
 * колонкой, подпись над контролом.
 *
 * @param label Подпись; если передан `htmlFor`, это `<label>` поля.
 * @param htmlFor id контрола.
 * @param description Пояснение под подписью.
 */
export function SettingRow({
  label,
  htmlFor,
  description,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-[13px] text-ink">
            {label}
          </label>
        ) : (
          <p className="text-[13px] text-ink">{label}</p>
        )}
        {description && <p className="mt-0.5 text-xs text-ink-3">{description}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * Липкая полоса «Есть несохранённые изменения» (спека §1.5): видна, только пока форма грязная;
 * на телефоне прилипает к низу экрана над нижней навигацией.
 *
 * @param dirty Есть ли что сохранять.
 * @param message Текст полосы.
 * @param cancelLabel Подпись «Отмена».
 * @param saveLabel Подпись «Сохранить».
 */
export function UnsavedChangesBar({
  dirty,
  message,
  cancelLabel,
  saveLabel,
  onCancel,
  onSave,
  saving = false,
  className,
}: {
  className?: string;
  dirty: boolean;
  message: string;
  cancelLabel: string;
  saveLabel: string;
  onCancel: () => void;
  onSave: () => void;
  saving?: boolean;
}) {
  if (!dirty) return null;
  return (
    <output
      className={`sticky bottom-[calc(var(--bottom-nav-h,0px)+env(safe-area-inset-bottom)+0.5rem)] z-30 flex items-center justify-between gap-3 rounded-card border border-line-2 bg-raised px-3 py-2 shadow-lg ${className ?? ''}`}
    >
      <span className="text-xs text-ink-2">{message}</span>
      <span className="flex shrink-0 gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={saving}>
          {cancelLabel}
        </Button>
        <Button size="sm" variant="primary" onClick={onSave} loading={saving}>
          {saveLabel}
        </Button>
      </span>
    </output>
  );
}
