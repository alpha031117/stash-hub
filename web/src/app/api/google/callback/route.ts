import { NextResponse, type NextRequest } from 'next/server'
import { requireUser } from '@/server/supabase'
import { assertCompanyAccess, exchangeCode, OAUTH_COOKIE } from '@/server/google'
import { errorMessage } from '@/server/http'

/** Google redirects here after consent; exchanges the code and saves tokens. */
export async function GET(req: NextRequest) {
  const settings = new URL('/settings', req.nextUrl.origin)
  try {
    const { supabase } = await requireUser()
    const params = req.nextUrl.searchParams
    const denied = params.get('error')
    if (denied) throw new Error(`Google denied access: ${denied}`)

    const raw = req.cookies.get(OAUTH_COOKIE)?.value
    if (!raw) throw new Error('OAuth session expired — try connecting again')
    const pending = JSON.parse(raw) as { state: string; verifier: string; companyId: string }
    if (params.get('state') !== pending.state) throw new Error('OAuth state mismatch — try again')

    const code = params.get('code')
    if (!code) throw new Error('No authorization code received')

    await assertCompanyAccess(supabase, pending.companyId)
    await exchangeCode(
      pending.companyId,
      code,
      pending.verifier,
      `${req.nextUrl.origin}/api/google/callback`,
    )
    settings.searchParams.set('google', 'connected')
  } catch (e) {
    settings.searchParams.set('google_error', errorMessage(e))
  }
  const res = NextResponse.redirect(settings)
  res.cookies.delete({ name: OAUTH_COOKIE, path: '/api/google' })
  return res
}
