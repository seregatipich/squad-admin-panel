/*
 * Applies the operator's saved theme before the first paint so a light theme
 * does not flash dark on every load. It only replays the snapshot that
 * ThemeCustomizer wrote to localStorage ('sq-theme-css'); the component remains
 * the single source of truth. Served as a static file because the CSP allows
 * inline scripts only with a per-request nonce.
 */
(() => {
  try {
    const raw = localStorage.getItem('sq-theme-css');
    if (!raw) return;
    const snapshot = JSON.parse(raw);
    const root = document.documentElement;
    for (const [name, value] of Object.entries(snapshot.vars || {})) {
      if (
        typeof value === 'string' &&
        (name.startsWith('--color-') ||
          name.startsWith('--radius-') ||
          name === '--font-sans' ||
          name === '--kit-icon-filter')
      ) {
        root.style.setProperty(name, value);
      }
    }
    if (snapshot.scheme === 'light' || snapshot.scheme === 'dark') {
      root.style.colorScheme = snapshot.scheme;
    }
    if (typeof snapshot.fontSize === 'string' && /^\d+(\.\d+)?px$/.test(snapshot.fontSize)) {
      root.style.fontSize = snapshot.fontSize;
    }
  } catch {
    // Corrupt snapshot or no storage: ThemeCustomizer applies the theme after hydration.
  }
})();
