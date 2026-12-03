'use client';

import { markStyle } from '@/components/mark-style';
import type { IconProps } from '@/components/ui';

/** Icon of a mark type by `mark_types.code`; an unknown code draws the generic flag. */
export function MarkTypeIcon({ code, ...rest }: { code: string } & IconProps) {
  const { Icon } = markStyle(code);
  return <Icon {...rest} />;
}
