'use client';

import type { ComponentType } from 'react';
import {
  ChatIcon,
  GlobeIcon,
  type IconProps,
  MailIcon,
  MegaphoneIcon,
  ShieldIcon,
  UsersIcon,
  WrenchIcon,
} from '@/components/ui';
import type { ScopeIconKey } from './helpers';

/** Значок скоупа чата: вектор из набора панели, цвет наследуется от текста. */
const SCOPE_ICON: Record<ScopeIconKey, ComponentType<IconProps>> = {
  globe: GlobeIcon,
  users: UsersIcon,
  shield: ShieldIcon,
  wrench: WrenchIcon,
  megaphone: MegaphoneIcon,
  mail: MailIcon,
  chat: ChatIcon,
};

export function ScopeIcon({ icon, ...rest }: { icon: ScopeIconKey } & IconProps) {
  const Glyph = SCOPE_ICON[icon] ?? ChatIcon;
  return <Glyph {...rest} />;
}
