'use client';
import { useId, useMemo, useState } from 'react';
import { Badge, SearchField } from '@/components/ui';
import {
  CATEGORY_LABELS,
  type MessageTemplate,
  pickableTemplates,
  resolvableTemplates,
  substituteTokens,
  type TokenContext,
} from '@/lib/messageTemplates';

/**
 * Список готовых сообщений: заголовок шаблона, категория и предпросмотр с уже
 * подставленными подстановками.
 *
 * Нажатие на шаблон подставляет его текст в поле сообщения и ничего не отправляет — это
 * сказано подписью над списком.
 *
 * Предлагаются только шаблоны, подстановки которых `context` может заполнить: иначе `{player}`
 * или `{server}` ушёл бы в отправляемый текст как есть. Если включённые шаблоны есть, но ни
 * один не подходит, список объясняет причину вместо общего «нет шаблонов».
 *
 * @param templates Все шаблоны; отбор по `is_enabled` и по `context` делает сам список.
 * @param context Значения подстановок (`{player}` и прочие) для предпросмотра и отправки.
 * @param onSelect Получает текст шаблона с уже выполненными подстановками.
 * @param emptyLabel Что показать, когда включённых шаблонов нет.
 */
export function TemplatePicker({
  templates,
  context,
  onSelect,
  emptyLabel = 'Нет доступных шаблонов.',
}: {
  templates: MessageTemplate[];
  context: TokenContext;
  onSelect: (text: string) => void;
  emptyLabel?: string;
}) {
  const enabled = useMemo(() => pickableTemplates(templates), [templates]);
  const pickable = useMemo(() => resolvableTemplates(enabled, context), [enabled, context]);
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

  if (enabled.length === 0) {
    return <p className="text-xs text-ink-3">{emptyLabel}</p>;
  }
  if (pickable.length === 0) {
    return (
      <p className="text-xs text-ink-3">
        Ни один из шаблонов не подходит: в них есть подстановки, которых здесь нет ({'{player}'} —
        имя игрока, {'{server}'} — название сервера).
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <p id={hintId} className="text-xs text-ink-3">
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
        className="max-h-96 space-y-2 overflow-y-auto pr-1"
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
                className="block w-full rounded-ctl border border-line bg-raised px-4 py-3 text-left transition-colors duration-150 hover:bg-line-2"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{template.title}</span>
                  <Badge size="sm">{CATEGORY_LABELS[template.category]}</Badge>
                </span>
                <span className="mt-1.5 line-clamp-3 block text-[13px] leading-snug text-ink-3">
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
