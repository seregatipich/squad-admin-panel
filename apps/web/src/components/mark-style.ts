import type { ComponentType } from 'react';
import {
  type BadgeTone,
  BoltIcon,
  CrosshairIcon,
  EyeIcon,
  FlagIcon,
  GaugeIcon,
  type IconProps,
  MegaphoneIcon,
  RefreshIcon,
  SkullIcon,
  WarningIcon,
} from '@/components/ui';

/** How one `mark_types.code` looks: a design-token tone and an icon from `components/ui/icons`. */
export interface MarkStyle {
  tone: Extract<BadgeTone, 'crit' | 'warn' | 'neutral'>;
  Icon: ComponentType<IconProps>;
}

/**
 * Local look of the mark types seeded by garnison-backend (`migrations/0010_alts_marks_reports_media.sql`).
 * The backend keeps only `{code, title, active}`, so tone and icon live here. Cheats are `crit`,
 * behaviour is `warn`.
 */
const MARK_STYLE: Readonly<Record<string, MarkStyle>> = {
  wallhack: { tone: 'crit', Icon: EyeIcon },
  aimbot: { tone: 'crit', Icon: CrosshairIcon },
  speedhack: { tone: 'crit', Icon: GaugeIcon },
  norecoil: { tone: 'crit', Icon: BoltIcon },
  macro: { tone: 'warn', Icon: RefreshIcon },
  exploit: { tone: 'warn', Icon: WarningIcon },
  griefing: { tone: 'warn', Icon: SkullIcon },
  ghosting: { tone: 'warn', Icon: MegaphoneIcon },
};

/** A type created after this release: neutral flag, the caller shows its code as text. */
const UNKNOWN_MARK_STYLE: MarkStyle = { tone: 'neutral', Icon: FlagIcon };

const TONE_ORDER: Record<MarkStyle['tone'], number> = { crit: 2, warn: 1, neutral: 0 };

/** Tone and icon of a mark type; an unknown or empty code gets the neutral style, never throws. */
export function markStyle(code: string): MarkStyle {
  return Object.hasOwn(MARK_STYLE, code) ? (MARK_STYLE[code] as MarkStyle) : UNKNOWN_MARK_STYLE;
}

/** Tone class for the left border of a mark card (design tokens `crit`/`warn`/`accent`). */
export function markBorderClass(code: string): string {
  const { tone } = markStyle(code);
  if (tone === 'crit') return 'border-l-crit text-crit-ink';
  if (tone === 'warn') return 'border-l-warn text-warn-ink';
  return 'border-l-accent text-ink';
}

/** The most severe of `codes` (first wins on a tie); `null` for none. */
export function topMarkCode(codes: readonly string[]): string | null {
  let top: string | null = null;
  for (const code of codes) {
    if (top === null || TONE_ORDER[markStyle(code).tone] > TONE_ORDER[markStyle(top).tone]) {
      top = code;
    }
  }
  return top;
}
