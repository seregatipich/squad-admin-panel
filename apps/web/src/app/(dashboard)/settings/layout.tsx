import type { ReactNode } from 'react';
import { pageTitle } from '@/lib/page-title';
import { SettingsFrame } from './SettingsFrame';

export const metadata = pageTitle('nav.group.settings');

/**
 * Каркас раздела «Настройки»: левый навигатор по разделам и одна ширина содержимого (`reading`,
 * max-w-3xl) на все страницы, по левому краю после навигатора (спека редизайна §1.5, решение 4a).
 * Ширина задана здесь, а не страницами, чтобы содержимое не прыгало по горизонтали при переходах.
 * Заголовок первого уровня остаётся у страниц: у каждой он свой.
 */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <SettingsFrame>{children}</SettingsFrame>;
}
