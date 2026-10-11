import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ru, type TranslationKey } from '@/i18n/dictionaries/ru';

/** Suffix every page title gets from the root layout's `title.template`. */
export const TITLE_TEMPLATE = `%s — ${ru['app.title']}`;

/**
 * Metadata that gives a page its tab title (WCAG 2.4.2). The root layout's
 * `title.template` appends the application name, so only the page's own name
 * belongs here.
 *
 * Most pages are client components, which cannot export `metadata`; they get a
 * sibling `layout.tsx` that exports this and re-exports {@link PassThroughLayout}.
 * Take the text from the dictionary — the `nav.*` label for a page in the
 * navigation tree, a `title.*` key otherwise — so the tab and the menu agree.
 *
 * @param key Dictionary key holding the Russian page name.
 */
export function pageTitle(key: TranslationKey): Metadata {
  return { title: ru[key] };
}

/**
 * A layout that renders its children unchanged. It exists only so a segment can
 * carry `metadata` (see {@link pageTitle}) without adding any markup.
 */
export function PassThroughLayout({ children }: { children: ReactNode }): ReactNode {
  return children;
}
