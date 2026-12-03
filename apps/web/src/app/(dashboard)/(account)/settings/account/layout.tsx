import type { ReactNode } from 'react';
import { pageTitle } from '@/lib/page-title';
import { SettingsFrame } from '../../../settings/SettingsFrame';

export const metadata = pageTitle('nav.account');

/**
 * «Аккаунт» живёт вне `settings/layout.tsx` ради своей ширины (таблицы оружия, техники и матчей),
 * но навигатор настроек слева и селект раздела на телефоне у него те же, что у остальных
 * `/settings/*` (Ж4).
 */
export default function AccountLayout({ children }: { children: ReactNode }) {
  return <SettingsFrame wide>{children}</SettingsFrame>;
}
