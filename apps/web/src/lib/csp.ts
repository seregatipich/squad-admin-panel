/**
 * Content-Security-Policy of the panel's pages, built per request by
 * `src/proxy.ts` so every response carries a fresh script nonce.
 *
 * `script-src` allows same-origin files and the request's nonce, never
 * `'unsafe-inline'`: the panel renders player-supplied strings (names, chat,
 * notes) to an operator whose session can drive the privileged bridge, so an
 * injected `<script>` or `onerror=` must not run. Next.js
 * reads the nonce from the request's `Content-Security-Policy` header and puts
 * it on its own inline hydration scripts; that only happens at request time,
 * which is why the root layout renders every page dynamically.
 *
 * `form-action 'self'` stops an injected `<form>` from posting the operator's
 * input to a foreign origin (`default-src` does not cover form targets). Frames
 * need no directive of their own: `frame-src` falls back to `default-src 'self'`.
 *
 * `style-src` keeps `'unsafe-inline'`: React `style={{…}}` attributes cannot
 * carry a nonce, and inline styles cannot execute code.
 *
 * @see https://nextjs.org/docs/app/guides/content-security-policy
 */

/** Request header through which the proxy hands the nonce to server components. */
export const NONCE_HEADER = 'x-nonce';

/** A fresh 128-bit nonce, base64-encoded. Uses Web Crypto, so it runs in the Edge runtime. */
export function createNonce(): string {
  return btoa(crypto.randomUUID());
}

export interface PolicyOptions {
  /** This request's nonce from {@link createNonce}. */
  nonce: string;
  /**
   * `false` adds `'unsafe-eval'`: `next dev` compiles client chunks with an
   * eval-based devtool, and without it the framework runtime never executes.
   * `next build` emits no `eval`, so production does without.
   */
  production: boolean;
  /**
   * The panel's public origin (`APP_ORIGIN`), e.g. `https://panel.example`.
   * Adds `wss://<host>` to `connect-src` for the backend's `/api/v1/ws`; without
   * it only same-origin connections are allowed.
   */
  appOrigin?: string | undefined;
}

/** Steam CDN hosts (avatars, profile images). */
const STEAM_IMAGE_HOSTS = 'https://*.steamstatic.com';

/** `wss://<host>` of `appOrigin`; `''` when it is unset or not an http(s) URL. */
function websocketSource(appOrigin: string | undefined): string {
  if (!appOrigin) return '';
  try {
    const url = new URL(appOrigin);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return ` ${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}`;
  } catch {
    return '';
  }
}

/**
 * Builds the policy for one response. It is the same for every page: App Router
 * soft navigation (`next/link`) keeps the policy of the document that was loaded
 * first, so a per-route policy would apply to the wrong pages.
 *
 * `'strict-dynamic'` lets the nonce-trusted framework scripts load their chunks
 * (and the dev-only mock worker bootstrap) without listing hosts. `connect-src`
 * adds `wss://<APP_ORIGIN host>` for the backend WebSocket.
 *
 * Besides the defaults it allows `img-src` for `data:` URIs (Monaco's editor
 * decorations) and the Steam CDN (`*.steamstatic.com`), `font-src 'self' data:`
 * (Monaco inlines its codicon font) and `worker-src 'self' blob:` (its language
 * workers start from blob URLs). The Monaco bundle is vendored into
 * `public/monaco/vs`, so no CDN is allowed.
 *
 * @returns The `Content-Security-Policy` header value.
 */
export function contentSecurityPolicy({ nonce, production, appOrigin }: PolicyOptions): string {
  const scriptSrc = `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${production ? '' : " 'unsafe-eval'"}`;
  const connectSrc = `connect-src 'self'${websocketSource(appOrigin)}`;
  return `default-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: ${STEAM_IMAGE_HOSTS}; ${connectSrc}; font-src 'self' data:; worker-src 'self' blob:`;
}
