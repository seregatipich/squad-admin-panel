'use client';

import { useTranslator } from '@/i18n/LocaleProvider';

/** `id` of the `<main>` element a layout hands to {@link SkipToContent}. */
export const MAIN_CONTENT_ID = 'main-content';

/**
 * Ссылка «Перейти к содержимому» — первый фокусируемый элемент оболочки
 * (WCAG 2.4.1): клавиатурный пользователь одним Tab проходит мимо верхней
 * панели с десятком пунктов сразу к странице. Видна только в фокусе.
 *
 * Цель — `<main id={MAIN_CONTENT_ID} tabIndex={-1}>`: без `tabIndex` браузер
 * прокрутит к якорю, но следующий Tab начнётся снова с верха страницы.
 */
export function SkipToContent() {
  const t = useTranslator();

  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-ctl focus:bg-accent focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-bg focus:no-underline"
    >
      {t('a11y.skipToContent')}
    </a>
  );
}
