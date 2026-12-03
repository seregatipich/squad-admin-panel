import { cn } from 'cn';
import type { ReactNode } from 'react';

/** Причина, по которой на экране ничего нет. */
export type EmptyStateVariant = 'initial' | 'filtered';

/**
 * Пустое состояние экрана: заголовок, объяснение и ровно одно действие.
 *
 * `initial` — «сущностей ещё нет», действие ведёт к созданию; `filtered` — «фильтр скрыл данные»,
 * действие — «Сбросить фильтры». Без различия оператор заведёт дубликаты, поэтому вариант
 * обязателен; выводится в `data-variant` для тестов.
 *
 * Текст приходит только пропсами: примитив не знает про словарь переводов.
 *
 * @param title Короткая формулировка, что именно отсутствует.
 * @param description Пояснение, почему пусто и что с этим делать.
 * @param action Кнопка или ссылка — для `filtered` это «Сбросить фильтры».
 * @param icon Декоративный значок; для скринридера он скрыт.
 * @param variant Причина пустоты, по умолчанию `initial`.
 * @param framed Пунктирная рамка, когда пустота занимает место целого блока без своей карточки.
 *
 * Вид — спека редизайна §1.6: значок в квадрате 40px на `bg-raised`, заголовок 13px, одна строка
 * пояснения, действие. `filtered` компактнее: «ничего не найдено» не должно выглядеть как
 * пустой раздел.
 */
export function EmptyState({
  title,
  description,
  action,
  icon,
  variant = 'initial',
  framed = false,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
  variant?: EmptyStateVariant;
  framed?: boolean;
}) {
  return (
    <div
      data-slot="empty"
      data-variant={variant}
      className={cn(
        'flex flex-col items-center gap-2 px-4 text-center',
        variant === 'filtered' ? 'py-8' : 'py-12',
        framed && 'rounded-card border border-dashed border-line',
      )}
    >
      {icon && (
        <span
          aria-hidden="true"
          className="mb-1 grid size-10 place-items-center rounded-ctl bg-raised text-ink-3 [&_svg]:size-5"
        >
          {icon}
        </span>
      )}
      {/* Не заголовок уровня h*: блок появляется в произвольном месте страницы
          и врезался бы в её структуру заголовков. */}
      <p className="text-[13px] font-semibold">{title}</p>
      {description && <p className="max-w-sm text-xs text-ink-3">{description}</p>}
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}
