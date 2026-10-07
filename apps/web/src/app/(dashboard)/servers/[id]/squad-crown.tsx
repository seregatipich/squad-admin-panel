import type { SquadCrown as SquadCrownData } from '@squad/shared-types';
import { crownTooltipLines } from './roster-format';

/** Серая корона — текущий командир, красная — создатель делегировал или ливнул. */
const CROWN_TONE = {
  grey: 'text-ink-2',
  red: 'text-crit',
} as const;

/** Глиф короны без подсказки — цвет и размер задаёт место использования. */
export function CrownGlyph({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d="M1.5 5.5 4.5 8 8 2.5 11.5 8l3-2.5-1.25 7.5H2.75z" />
    </svg>
  );
}

/**
 * Серая корона текущего командира отряда: рисуется по `is_leader`, данных
 * истории отрядов для неё не нужно.
 */
export function LeaderCrown() {
  return (
    <span
      role="img"
      aria-label="Командир отряда"
      title="Командир отряда"
      className={`inline-flex shrink-0 ${CROWN_TONE.grey}`}
    >
      <CrownGlyph className="size-4" />
    </span>
  );
}

/**
 * Красная корона создателя отряда в строке ростера: игрок передал
 * командование товарищу или ушёл из отряда/с сервера, будучи командиром.
 * Подсказка и `aria-label` перечисляют отряды построчно.
 */
export function SquadCrown({ crown }: { crown: SquadCrownData }) {
  const label = crownTooltipLines(crown).join('\n');
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-flex shrink-0 ${CROWN_TONE.red}`}
    >
      <CrownGlyph className="size-4" />
    </span>
  );
}
