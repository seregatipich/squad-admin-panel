// Intentionally thin proxy (Next.js 16's name for middleware). It does *not* authorise; that is the
// DAL's job via requireSession(). CVE-2025-29927 showed that using
// middleware as an auth gate is unsafe, and this repo's design
// consistently uses server-side session checks in (dashboard)/layout.tsx.
//
// It does two things: a cookie-presence redirect to /login for the protected
// prefixes, and the per-request Content-Security-Policy with a fresh script
// nonce (see src/lib/csp.ts), which is why it runs on every page.
import { type NextRequest, NextResponse } from 'next/server';
import { contentSecurityPolicy, createNonce, NONCE_HEADER } from '@/lib/csp';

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
  '/appeals',
  '/audit',
  '/balancer',
  '/banned-names',
  '/chat',
  '/clans',
  '/combat-log',
  '/dashboard',
  '/events',
  '/external-bans',
  '/issues',
  '/leaderboards',
  '/logs',
  '/matches',
  '/me',
  '/moderation',
  '/notes',
  '/reports',
  '/servers',
  '/settings',
  '/statistics',
  '/suspects',
  '/users',
  '/vips',
  '/votes',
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
    SESSION_REDIRECT_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  ) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  const nonce = createNonce();
  const policy = contentSecurityPolicy({
    nonce,
    production: process.env.NODE_ENV === 'production',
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
      // icons, vendored monaco, the theme bootstrap script) need no document
      // policy, and none of them is a session-gated page.
      source:
        '/((?!api|health|ready|_next/static|_next/image|favicon.ico|kits/|monaco/|theme-init.js).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
