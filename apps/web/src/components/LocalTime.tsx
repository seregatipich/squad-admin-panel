'use client';

import { useSyncExternalStore } from 'react';
import { formatAbsolute } from '@/components/ui';
import { useIntlLocale } from '@/i18n/LocaleProvider';

const subscribeNever = () => () => {};
const isHydrated = () => true;
const isServerRender = () => false;

interface LocalTimeProps {
  /** ISO timestamp (or anything `Date` parses). */
  value: string;
  /** Shown for an unparsable value. */
  fallback?: string;
  className?: string;
}

/**
 * The panel's one rule for a timestamp in a table: the viewer's local time as
 * the text, the UTC instant in the tooltip (`title`).
 *
 * A server render (and the hydration pass) has no viewer time zone, so it
 * prints the UTC value; the browser swaps in local time right after hydration.
 * Rendering local time on the server would print the server's zone and React
 * keeps mismatched server text on hydration, so the first pass is UTC on both
 * sides by construction.
 */
export function LocalTime({ value, fallback = '—', className }: LocalTimeProps) {
  const locale = useIntlLocale();
  const hydrated = useSyncExternalStore(subscribeNever, isHydrated, isServerRender);

  const utc = formatAbsolute(value, locale, 'UTC');
  if (utc === null) return <span className={className}>{fallback}</span>;

  const text = hydrated ? formatAbsolute(value, locale) : utc;
  return (
    <time dateTime={new Date(value).toISOString()} title={`${utc} UTC`} className={className}>
      {text}
    </time>
  );
}
