import { pageTitle } from '@/lib/page-title';

/**
 * The section shell is a client component (`ServerSectionLayout`), which cannot
 * export `metadata`; this server module carries the tab title for the overview
 * and re-exports the shell unchanged. Each subsection sets its own title in a
 * layout next to its page.
 */
export { default } from './ServerSectionLayout';

export const metadata = pageTitle('title.server');
