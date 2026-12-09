import { NextResponse, type NextRequest } from 'next/server'

// Paths reachable without a session.
const PUBLIC_PATHS = ['/login', '/signup', '/forgot-password', '/reset-password']
const SESSION_COOKIE = 'stashhub_session'

/**
 * Optimistic page guard: redirects to /login when there is no session cookie.
 * It only checks that the cookie exists — the FastAPI backend validates the
 * session on every /api call (and answers 401, which sends the browser to
 * /login). /api/* is excluded from the matcher and goes straight to the
 * rewrite in next.config.ts.
 */
export function proxy(request: NextRequest) {
  const hasSession = request.cookies.has(SESSION_COOKIE)
  const { pathname } = request.nextUrl
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))

  if (!hasSession && !isPublic) {
    return NextResponse.redirect(new URL('/login', request.url))
  }
  if (hasSession && (pathname === '/login' || pathname === '/signup')) {
    return NextResponse.redirect(new URL('/dashboard', request.url))
  }
  return NextResponse.next()
}

export const config = {
  matcher: [
    // Everything except the API, Next internals and static files.
    '/((?!api/|_next/static|_next/image|favicon.ico|.*\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
}
