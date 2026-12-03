'use client';

import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react';
import { applyTheme, type PanelTheme } from '@/lib/theme';

interface ShellState {
  theme: PanelTheme;
  toggleTheme: () => void;
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
}

const ShellStateContext = createContext<ShellState | null>(null);

/**
 * Theme and the mobile «Ещё» sheet, shared by every place that shows them: the header, the sidebar
 * account menu and the «Ещё» footer switch the same theme; ☰ and the bottom «Ещё» open one sheet.
 */
export function ShellStateProvider({
  initialTheme,
  children,
}: {
  initialTheme: PanelTheme;
  children: ReactNode;
}) {
  const [theme, setTheme] = useState(initialTheme);
  const [moreOpen, setMoreOpen] = useState(false);
  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next: PanelTheme = current === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      return next;
    });
  }, []);
  const value = useMemo(
    () => ({ theme, toggleTheme, moreOpen, setMoreOpen }),
    [theme, toggleTheme, moreOpen],
  );
  return <ShellStateContext.Provider value={value}>{children}</ShellStateContext.Provider>;
}

export function useShellState(): ShellState {
  const state = useContext(ShellStateContext);
  if (!state) throw new Error('useShellState must be used inside ShellStateProvider');
  return state;
}
