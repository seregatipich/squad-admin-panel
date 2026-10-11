/**
 * Мини-флаг фракции Squad рядом с её названием на карточке сервера.
 *
 * Emoji-флаги на Windows не рисуются (набор Segoe UI Emoji их не содержит),
 * поэтому флаг строится из полос SVG по имени фракции из журнала матча
 * («Russian Ground Forces» → российский триколор). Незнакомая фракция
 * получает нейтральный шеврон с инициалами — она всё ещё отличима от соседней.
 */

interface FlagSpec {
  /** Горизонтальные полосы сверху вниз. */
  stripes?: readonly string[];
  /** Кантон (верхний левый блок) поверх полос. */
  canton?: string;
  /** Центральный кружок. */
  dot?: string;
  /** Вертикальные полосы вместо горизонтальных. */
  vertical?: boolean;
}

/**
 * Порядок важен: первое совпавшее ключевое слово выигрывает. Сокращения «US» и
 * «UK» ищутся только как отдельные слова: подстрока «us» живёт в «Australian»,
 * а «uk» — в «Ukrainian», и эти фракции получали бы чужой флаг.
 */
const FACTION_FLAGS: ReadonlyArray<{ match: RegExp; spec: FlagSpec }> = [
  // ВДВ сопоставляется раньше «Russian»: у него свой флаг.
  { match: /vdv|airborne|десант/i, spec: { stripes: ['#5b8bc4', '#5b8bc4', '#3f7d52'] } },
  {
    match: /russian|russia|росс/i,
    spec: { stripes: ['#e8e8e8', '#3a5aa8', '#c44848'] },
  },
  {
    match: /united states|\busa\b|usmc|marine|american|(?<!\w)u\.?s\.?(?!\w)/i,
    spec: { stripes: ['#b34a4a', '#e8e8e8', '#b34a4a', '#e8e8e8', '#b34a4a'], canton: '#3a4a6e' },
  },
  {
    match: /canad/i,
    spec: { stripes: ['#c84848', '#e8e8e8', '#e8e8e8', '#c84848'], vertical: true },
  },
  {
    match: /british|united kingdom|(?<!\w)u\.?k\.?(?!\w)/i,
    spec: { stripes: ['#3a4a7a', '#c44848', '#3a4a7a'] },
  },
  { match: /ukrain|укра/i, spec: { stripes: ['#4a7ab8', '#d8b848'] } },
  { match: /turk/i, spec: { stripes: ['#b84848'], dot: '#e8e8e8' } },
  {
    match: /liberation|\bpla\b|chinese|china/i,
    spec: { stripes: ['#b84848'], canton: '#d8b848' },
  },
  { match: /austral/i, spec: { stripes: ['#2e3e58'], canton: '#5a6a8a' } },
  { match: /polish|poland/i, spec: { stripes: ['#e8e8e8', '#b84848'] } },
  {
    match: /militia|irregular/i,
    spec: { stripes: ['#4a5a3a', '#8a7a48', '#4a5a3a'] },
  },
  {
    match: /insurgent/i,
    spec: { stripes: ['#3a3a32', '#5a5a48', '#3a3a32'], dot: '#8a9a5a' },
  },
  {
    match: /middle east|\bmea\b|arab/i,
    spec: { stripes: ['#3a5a3a', '#e8e8e8', '#2e2e2e'] },
  },
  { match: /german/i, spec: { stripes: ['#2e2e2e', '#b84848', '#d8b848'] } },
  { match: /french|france/i, spec: { stripes: ['#3a5aa8', '#e8e8e8', '#c44848'], vertical: true } },
];

function flagSpec(faction: string): FlagSpec | null {
  return FACTION_FLAGS.find((f) => f.match.test(faction))?.spec ?? null;
}

function initials(faction: string): string {
  const words = faction.split(/\s+/).filter((w) => /[A-Za-zА-Яа-я]/.test(w));
  const chars = words.slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '');
  return chars.join('') || '?';
}

export function FactionFlag({
  faction,
  className = 'h-3.5 w-6',
}: {
  /** Имя фракции из журнала матча; при `null` рисуется нейтральный шеврон. */
  faction: string | null | undefined;
  className?: string;
}) {
  const spec = faction ? flagSpec(faction) : null;
  const label = faction ?? 'фракция неизвестна';

  if (!spec) {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={`inline-flex shrink-0 items-center justify-center rounded-[2px] border border-line-2 bg-raised font-mono text-[7px] font-semibold leading-none text-ink-3 ${className}`}
      >
        {faction ? initials(faction) : '—'}
      </span>
    );
  }

  const stripeH = 16 / (spec.stripes?.length ?? 1);
  const stripeW = 24 / (spec.stripes?.length ?? 1);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 24 16"
      className={`shrink-0 rounded-[2px] border border-line-2 ${className}`}
    >
      <title>{label}</title>
      {spec.stripes?.map((color, i) =>
        spec.vertical ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: static flag stripes, never reordered
          <rect key={i} x={i * stripeW} y="0" width={stripeW} height="16" fill={color} />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: static flag stripes, never reordered
          <rect key={i} x="0" y={i * stripeH} width="24" height={stripeH} fill={color} />
        ),
      )}
      {spec.canton ? <rect x="0" y="0" width="10" height="8" fill={spec.canton} /> : null}
      {spec.dot ? <circle cx="12" cy="8" r="3" fill={spec.dot} /> : null}
    </svg>
  );
}
