'use client';

import { useSyncExternalStore } from 'react';
import { formatAbsolute } from '@/components/ui';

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
 * The panel's one rule for a timestamp in a table: viewer's local time as the text, the UTC instant in the tooltip (`title`).
 * Server render and hydration have no viewer time zone, so the first pass prints UTC on both sides (React keeps mismatched server
 * text); the browser swaps in local time right after hydration.
 */
export function LocalTime({ value, fallback = '—', className }: LocalTimeProps) {
  const hydrated = useSyncExternalStore(subscribeNever, isHydrated, isServerRender);

  const utc = formatAbsolute(value, undefined, 'UTC');
  if (utc === null) return <span className={className}>{fallback}</span>;

  const text = hydrated ? formatAbsolute(value) : utc;
  return (
    <time dateTime={new Date(value).toISOString()} title={`${utc} UTC`} className={className}>
      {text}
    </time>
  );
}
