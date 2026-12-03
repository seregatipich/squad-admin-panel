// Intentionally thin proxy (Next.js 16's name for middleware). It does not authorise: that is the
// DAL requireSession() job, since middleware as an auth gate is unsafe (CVE-2025-29927). It only
// redirects to /login on a missing session cookie for protected prefixes and sets the per-request
// Content-Security-Policy nonce (src/lib/csp.ts), which is why it runs on every page.
import { type NextRequest, NextResponse } from 'next/server';
import { isMockMode, mockSessionActive } from '@/lib/api-mode';
import { contentSecurityPolicy, createNonce, NONCE_HEADER } from '@/lib/csp';
import { isRouteHidden, SOON_PATH } from '@/lib/features';

const SESSION_COOKIE = '__Host-sid';

/**
 * Top-level URL segments of the session-gated route groups, `(dashboard)` and
 * `(me)`. A request without the session cookie is bounced to `/login` before
 * the server renders anything; one with a stale cookie still reaches the group
 * layout, whose `requireSession()` is the real check. `test/proxy.test.ts`
 * fails when a new top-level folder in those groups is missing here.
 */
const SESSION_REDIRECT_PREFIXES = [
  '/all-players',
  '/audit',
  '/banned-names',
  '/chat',
  '/clans',
  '/combat-log',
  '/dashboard',
  '/events',
  '/external-bans',
  '/leaderboards',
  '/logs',
  '/matches',
  '/me',
  '/moderation',
  '/notes',
  '/servers',
  '/settings',
  '/suspects',
  '/users',
  '/vips',
];

/**
 * Redirects a cookie-less request for a protected prefix to `/login`, and
 * otherwise passes it on with the nonce policy set on both the forwarded
 * request (Next.js reads the nonce from there for its inline scripts) and the
 * response.
 */
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (
    !req.cookies.has(SESSION_COOKIE) &&
    !(isMockMode() && mockSessionActive(req.cookies.get('mock-auth')?.value)) &&
    SESSION_REDIRECT_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  ) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    // The page to come back to after the Steam login; `/login` validates it
    // (`isSafeReturnPath`) before keeping it, so this never redirects off-site.
    url.search = '';
    url.searchParams.set('next', `${pathname}${req.nextUrl.search}`);
    return NextResponse.redirect(url);
  }

  // A section not yet on garnison-backend shows «раздел скоро будет», not a failing screen.
  if (isRouteHidden(pathname)) {
    const url = req.nextUrl.clone();
    url.pathname = SOON_PATH;
    url.search = '';
    return NextResponse.redirect(url);
  }

  const nonce = createNonce();
  const policy = contentSecurityPolicy({
    nonce,
    production: process.env.NODE_ENV === 'production',
    appOrigin: process.env.APP_ORIGIN,
  });
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set(NONCE_HEADER, nonce);
  requestHeaders.set('content-security-policy', policy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = {
  matcher: [
    {
      // Every page. The API (served by Fastify behind the same origin), the
      // health probes, build assets and the static files in `public/` (kit
      // icons, game images, sounds, vendored monaco) need no document
      // policy, and none of them is a session-gated page.
      source:
        '/((?!api|health|ready|_next/static|_next/image|favicon.ico|kits/|maps/|weapons/|vehicles/|audio/|monaco/).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
