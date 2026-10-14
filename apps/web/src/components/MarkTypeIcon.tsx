'use client';

import type { ComponentType } from 'react';
import {
  BoxesIcon,
  ChatWarningIcon,
  CrosshairIcon,
  EyeIcon,
  FlagIcon,
  GaugeIcon,
  type IconProps,
  RefreshIcon,
  SkullIcon,
  WarningIcon,
} from '@/components/ui';

/** Значок типа метки по slug из API (`mark_types.icon`). Неизвестный slug — метка, заведённая после релиза фронта, поэтому рисуется общим флажком. */
const SLUG_ICON: Record<string, ComponentType<IconProps>> = {
  'scan-eye': EyeIcon,
  crosshair: CrosshairIcon,
  gauge: GaugeIcon,
  boxes: BoxesIcon,
  'refresh-cw': RefreshIcon,
  skull: SkullIcon,
  'file-warning': WarningIcon,
  'message-square-warning': ChatWarningIcon,
};

export function MarkTypeIcon({ icon, ...rest }: { icon: string } & IconProps) {
  const Glyph = SLUG_ICON[icon] ?? FlagIcon;
  return <Glyph {...rest} />;
}
