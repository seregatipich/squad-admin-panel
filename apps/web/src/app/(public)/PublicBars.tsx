/**
 * Столбчатая диаграмма публичных страниц с подписями осей (§2.H): слева шкала «максимум / 0»,
 * снизу — подписи отдельных столбиков. Число за каждым столбиком живёт в подсказке, поэтому
 * сама полоса скрыта от программ чтения с экрана; оси подписаны словами в `caption`.
 */
export function PublicBars({
  bars,
  max,
  yLabel,
  caption,
}: {
  bars: Array<{ key: string; value: number; title: string; tick?: string | null }>;
  /** Значение, которому соответствует полная высота. */
  max: number;
  /** Подпись верхнего края шкалы, например «90 игроков». */
  yLabel: string;
  /** Подпись осей словами под графиком. */
  caption: string;
}) {
  return (
    <figure className="m-0 space-y-2">
      <div className="flex gap-2">
        <div
          aria-hidden="true"
          className="flex h-28 w-16 shrink-0 flex-col justify-between text-right text-2xs tabular-nums text-ink-4"
        >
          <span>{yLabel}</span>
          <span>0</span>
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div
            aria-hidden="true"
            className="flex h-28 items-end gap-1 border-b border-l border-line"
          >
            {bars.map((bar) => (
              <div
                key={bar.key}
                className="flex-1 rounded-t bg-accent"
                title={bar.title}
                style={{ height: `${Math.max(2, (bar.value / max) * 100)}%` }}
              />
            ))}
          </div>
          <div aria-hidden="true" className="flex gap-1 text-2xs tabular-nums text-ink-4">
            {bars.map((bar) => (
              <span key={bar.key} className="flex-1 overflow-visible whitespace-nowrap">
                {bar.tick ?? ''}
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="pl-[4.5rem] text-2xs text-ink-3">{caption}</figcaption>
    </figure>
  );
}
