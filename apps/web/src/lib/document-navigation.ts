/**
 * A full document navigation (not a client-side route change): the Steam login
 * and other backend redirects must load as documents. One seam so tests can
 * observe it without driving `window.location`.
 */
export function navigateDocument(url: string): void {
  window.location.assign(url);
}
