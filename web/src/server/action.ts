import 'server-only'
import { requireUser, type AuthedContext } from '@/server/supabase'
import { errorMessage } from '@/server/http'
import type { ActionResult } from '@/lib/api'

/**
 * Runs a Server Action body as the signed-in user. Returns a result object
 * instead of throwing, because Next.js redacts thrown error messages in
 * production builds; the client unwraps it with `unwrap()` from lib/api.
 */
export async function runAction<T>(
  fn: (ctx: AuthedContext) => Promise<T>,
): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn(await requireUser()) }
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
}
