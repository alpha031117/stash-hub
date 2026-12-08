import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/server/supabase'

/**
 * Landing point for Supabase email links (signup confirmation, password
 * recovery). Exchanges the one-time ?code= for a session cookie, then
 * continues to ?next= (same-origin paths only).
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl
  const code = searchParams.get('code')
  const nextParam = searchParams.get('next') ?? '/dashboard'
  const next = nextParam.startsWith('/') && !nextParam.startsWith('//') ? nextParam : '/dashboard'

  if (code) {
    const supabase = await createClient()
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) return NextResponse.redirect(`${origin}${next}`)
  }

  const url = new URL('/login', origin)
  url.searchParams.set('error', searchParams.get('error_description') ?? 'This link is invalid or has expired.')
  return NextResponse.redirect(url)
}
