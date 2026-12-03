'use client';

import { markStyle } from '@/components/mark-style';
import { Badge } from '@/components/ui';

/**
 * One mark type as a pill: local tone and icon of the code (`mark-style.ts`) and its title.
 * An unknown code renders neutral with the code itself as the text.
 *
 * @param code `mark_types.code`.
 * @param title Title from `GET /mark-types`; the code when absent.
 * @param hint Tooltip, e.g. the mark comment; the title when absent.
 */
export function PlayerMarkBadge({
  code,
  title,
  hint,
}: {
  code: string;
  title?: string;
  hint?: string | null;
}) {
  const { tone, Icon } = markStyle(code);
  const text = title ?? code;
  return (
    <Badge tone={tone} size="sm" title={hint ?? text}>
      <Icon className="size-3" aria-hidden />
      <span>{text}</span>
    </Badge>
  );
}
