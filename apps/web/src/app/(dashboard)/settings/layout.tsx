import type { ReactNode } from 'react';
import { PageContainer } from '@/components/ui';
import { pageTitle } from '@/lib/page-title';

export const metadata = pageTitle('nav.group.settings');

/**
 * Каркас раздела «Настройки»: одна ширина содержимого (`reading`, max-w-3xl, дизайн-система §3) на все страницы.
 * Ширина задана здесь, а не страницами, чтобы содержимое не прыгало по горизонтали при переходах.
 * Заголовок первого уровня остаётся у страниц: у каждой он свой.
 */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <PageContainer width="reading">{children}</PageContainer>;
}
