/**
 * Свёрнутость сайдбара на desktop переживает перезагрузку (§2.A «свёрнутое состояние
 * запоминается», ревью W1): cookie читает серверный layout, чтобы первая отрисовка уже была
 * в нужном виде, без мигания.
 */
export const SIDEBAR_COOKIE = 'sidebar_state';

/** Развёрнут, если явно не сохранено «свёрнут». */
export function parseSidebarOpen(value: string | null | undefined): boolean {
  return value !== 'false';
}

/** `document.cookie` assignment. Not `Secure`: the dev server is plain HTTP. */
export function sidebarCookieHeader(open: boolean): string {
  return `${SIDEBAR_COOKIE}=${open}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

export function persistSidebarOpen(open: boolean): void {
  // biome-ignore lint/suspicious/noDocumentCookie: synchronous cookie the dashboard layout reads
  document.cookie = sidebarCookieHeader(open);
}
