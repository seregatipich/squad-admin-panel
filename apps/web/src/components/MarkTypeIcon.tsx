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

/**
 * Значок типа метки по её slug-строке из API.
 *
 * Слаги хранятся в базе (`mark_types.icon`), поэтому неизвестное значение —
 * не ошибка, а метка, заведённая после релиза фронта: такие типы рисуются
 * общим флажком, чтобы строка метки не теряла маркер.
 */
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
