import { createHash, randomBytes } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { requireUser } from '@/server/supabase'
import { assertCompanyAccess, googleClientConfig, OAUTH_COOKIE } from '@/server/google'
import { errorMessage } from '@/server/http'


/**
 * Starts the Google Calendar OAuth (PKCE) flow for one company: stashes the
 * verifier + state in a short-lived httpOnly cookie and redirects to Google.
 */
export async function GET(req: NextRequest) {
  const settings = new URL('/settings', req.nextUrl.origin)
  try {
    const { supabase } = await requireUser()
    const companyId = req.nextUrl.searchParams.get('companyId')
    if (!companyId) throw new Error('Select a company first')
    await assertCompanyAccess(supabase, companyId)

    const cfg = googleClientConfig()
    if (!cfg) throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in web/.env.local')

    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const state = randomBytes(16).toString('base64url')

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    authUrl.search = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: `${req.nextUrl.origin}/api/google/callback`,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/calendar.readonly',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent',
      state,
    }).toString()

    const res = NextResponse.redirect(authUrl)
    res.cookies.set(OAUTH_COOKIE, JSON.stringify({ state, verifier, companyId }), {
      httpOnly: true,
      sameSite: 'lax',
      path: '/api/google',
      maxAge: 10 * 60,
    })
    return res
  } catch (e) {
    settings.searchParams.set('google_error', errorMessage(e))
    return NextResponse.redirect(settings)
  }
}
