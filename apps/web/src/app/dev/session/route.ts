import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE } from '@/lib/dal';

/**
 * Local development only: sets the panel session cookie from a `seed-demo` or
 * `mint:owner-session` token, then redirects home. Steam OAuth is awkward on
 * plain http://localhost; this path is disabled in production builds.
 */
export async function GET(request: Request) {
  if (process.env.NODE_ENV === 'production') {
    return new Response(null, { status: 404 });
  }

  const token = new URL(request.url).searchParams.get('t')?.trim();
  if (!token || !/^s_[^_\s]+_[A-Za-z0-9_-]+$/.test(token)) {
    return new Response('missing or invalid t query param', { status: 400 });
  }

  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 24 * 60 * 60,
  });

  redirect('/');
}
