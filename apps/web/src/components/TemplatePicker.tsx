'use client';
import { useId, useMemo, useState } from 'react';
import { Badge, SearchField } from '@/components/ui';
import {
  CATEGORY_LABELS,
  type MessageTemplate,
  pickableTemplates,
  substituteTokens,
  type TokenContext,
} from '@/lib/messageTemplates';

/**
 * Список готовых сообщений: заголовок шаблона, категория и предпросмотр с уже
 * подставленными подстановками.
 *
 * Нажатие на шаблон немедленно подставляет его текст в поле сообщения и
 * ничего не отправляет. Это сказано подписью над списком: без неё оператор не
 * знает, чем кончится нажатие, и в окне, где соседняя кнопка шлёт сообщение
 * на сервер, догадываться об этом он не должен.
 *
 * @param context Значения подстановок (`{player}` и прочие) для предпросмотра.
 * @param onSelect Получает текст шаблона с уже выполненными подстановками.
 * @param emptyLabel Что показать, когда включённых шаблонов нет.
 */
export function TemplatePicker({
  templates,
  context,
  onSelect,
  emptyLabel = 'Нет доступных шаблонов.',
  compact = false,
}: {
  templates: MessageTemplate[];
  context: TokenContext;
  onSelect: (text: string) => void;
  emptyLabel?: string;
  /**
   * Компактный вид для узких окон (предупреждение): меньше отступы и
   * подписи, список короче — больше шаблонов помещается на экран.
   */
  compact?: boolean;
}) {
  const pickable = useMemo(() => pickableTemplates(templates), [templates]);
  const [query, setQuery] = useState('');
  const hintId = useId();

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return pickable;
    return pickable.filter(
      (template) =>
        template.title.toLowerCase().includes(needle) ||
        template.body.toLowerCase().includes(needle) ||
        (CATEGORY_LABELS[template.category] ?? '').toLowerCase().includes(needle),
    );
  }, [pickable, query]);

  if (pickable.length === 0) {
    return <p className="text-xs text-ink-3">{emptyLabel}</p>;
  }

  return (
    <div className="space-y-2">
      <p id={hintId} className={`${compact ? 'text-2xs' : 'text-xs'} text-ink-3`}>
        Нажмите шаблон — его текст сразу подставится в поле сообщения.
      </p>
      <SearchField
        value={query}
        onCommit={setQuery}
        delay={150}
        placeholder="Найти шаблон по названию или тексту"
        label="Поиск по шаблонам"
        clearLabel="Очистить поиск шаблонов"
      />
      {/* Список увеличен и ограничен по высоте с собственной прокруткой:
          десяток шаблонов иначе уводит поле ввода под нижний край окна. */}
      <ul
        className={`${compact ? 'max-h-60 space-y-1' : 'max-h-96 space-y-2'} overflow-y-auto pr-1`}
        aria-label="Шаблоны сообщений"
        aria-describedby={hintId}
      >
        {visible.map((template) => {
          const preview = substituteTokens(template.body, context);
          return (
            <li key={template.id}>
              <button
                type="button"
                onClick={() => onSelect(preview)}
                className={`block w-full rounded-ctl border border-line bg-raised text-left transition-colors duration-150 hover:bg-line-2 ${
                  compact ? 'px-2.5 py-1.5' : 'px-4 py-3'
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className={`${compact ? 'text-xs' : 'text-sm'} font-medium text-ink`}>
                    {template.title}
                  </span>
                  <Badge size="sm">{CATEGORY_LABELS[template.category]}</Badge>
                </span>
                <span
                  className={`${compact ? 'mt-1 line-clamp-2 text-2xs' : 'mt-1.5 line-clamp-3 text-sm'} block leading-snug text-ink-3`}
                >
                  {preview}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {visible.length === 0 ? (
        <p className="text-xs text-ink-3">По запросу ничего не нашлось.</p>
      ) : null}
    </div>
  );
}
