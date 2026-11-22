'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'squad.nav.journals-open';

/**
 * Whether the folded «Журналы» group is open (spec 4a): closed by default, opens by itself while
 * one of its pages is open, and remembers the operator's own choice between visits.
 *
 * @param active A page of the group is open.
 */
export function useJournalsOpen(active: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(active);

  useEffect(() => {
    if (active) {
      setOpen(true);
      return;
    }
    try {
      setOpen(window.localStorage.getItem(STORAGE_KEY) === '1');
    } catch {
      // Storage can be disabled; the group simply starts folded.
    }
  }, [active]);

  const choose = (next: boolean) => {
    setOpen(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Not remembered, still toggled.
    }
  };
  return [open, choose];
}
