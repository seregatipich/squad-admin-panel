import type { KeyboardEvent } from 'react';

/**
 * Клавиатура для `role="tablist"` по WAI-ARIA APG (Tabs, автоматическая
 * активация): стрелки переключают вкладки по кругу, Home/End прыгают на
 * крайние, фокус и выбор переходят вместе — так же устроен
 * {@link SegmentedControl}.
 *
 * Это обработчик события, а не хук: вкладки карточки игрока считаются после
 * раннего `return`, и хук туда поставить нельзя. Кнопки вкладок должны лежать
 * внутри элемента с обработчиком, иметь `role="tab"` и идти в том же порядке,
 * что и `ids`: фокус получает кнопка с тем же индексом. Парный `tabIndex` —
 * `tabIndex={selected ? 0 : -1}` у каждой кнопки: в порядок Tab попадает одна
 * вкладка, остальные достигаются стрелками.
 *
 * @param event Событие `keydown` на элементе `role="tablist"`.
 * @param ids Идентификаторы вкладок слева направо.
 * @param current Идентификатор выбранной вкладки.
 * @param onSelect Вызывается с идентификатором вкладки, ставшей выбранной.
 */
export function handleTablistKeyDown<T extends string>(
  event: KeyboardEvent<HTMLElement>,
  ids: readonly T[],
  current: T,
  onSelect: (id: T) => void,
): void {
  const count = ids.length;
  const from = ids.indexOf(current);
  if (count === 0 || from === -1) return;

  let target: number;
  switch (event.key) {
    case 'ArrowRight':
      target = (from + 1) % count;
      break;
    case 'ArrowLeft':
      target = (from - 1 + count) % count;
      break;
    case 'Home':
      target = 0;
      break;
    case 'End':
      target = count - 1;
      break;
    default:
      return;
  }

  const nextId = ids[target];
  if (nextId === undefined) return;
  event.preventDefault();
  event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[target]?.focus();
  if (nextId !== current) onSelect(nextId);
}
