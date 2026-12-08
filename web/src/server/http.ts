import 'server-only'
import type { NextRequest } from 'next/server'
import { requireUser, UnauthorizedError, type AuthedContext } from '@/server/supabase'

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message)
  return String(e)
}

/**
 * Wraps a GET route handler: requires a signed-in user, serialises the result
 * as JSON, and maps failures to { error } with 401 / 500.
 */
export function authedRoute<T>(
  fn: (ctx: AuthedContext, req: NextRequest) => Promise<T>,
) {
  return async (req: NextRequest) => {
    try {
      const ctx = await requireUser()
      return Response.json(await fn(ctx, req))
    } catch (e) {
      const status = e instanceof UnauthorizedError ? 401 : 500
      return Response.json({ error: errorMessage(e) }, { status })
    }
  }
}

export function requiredParam(req: NextRequest, name: string): string {
  const value = req.nextUrl.searchParams.get(name)
  if (!value) throw new Error(`Missing query parameter: ${name}`)
  return value
}
