import { kitDisplay } from './helpers';

/**
 * The kit a player had in a kill-feed row: a small kit icon (when the candidate roles share one)
 * and its short name, with the role ids in the tooltip. Renders nothing for a row without a kit.
 */
export function KitBadge({ kit }: { kit: string | null }) {
  const display = kitDisplay(kit);
  if (!display) return null;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 text-2xs text-ink-3"
      title={`Кит: ${display.title}`}
    >
      {display.iconSrc ? (
        // biome-ignore lint/performance/noImgElement: kit icon is a small static asset from public/
        <img
          src={display.iconSrc}
          alt=""
          width={16}
          height={16}
          loading="lazy"
          decoding="async"
          className="size-4 shrink-0 [filter:var(--kit-icon-filter)]"
        />
      ) : null}
      {display.label}
    </span>
  );
}
