import 'server-only'
import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import type { SupabaseClient, User } from '@supabase/supabase-js'

export function supabaseEnv() {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_ANON_KEY
  if (!url || !key) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_ANON_KEY in web/.env.local')
  }
  return { url, key }
}

/**
 * Per-request Supabase client bound to the signed-in user's cookie session.
 * Every query runs as that user, so the RLS policies in supabase/migrations
 * still decide what is visible — the server adds no extra privilege.
 */
export async function createClient() {
  const cookieStore = await cookies()
  const { url, key } = supabaseEnv()
  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll()
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options)
          }
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // proxy.ts refreshes the session cookie on every request instead.
        }
      },
    },
  })
}

export class UnauthorizedError extends Error {
  constructor() {
    super('Not signed in')
  }
}

export type AuthedContext = { supabase: SupabaseClient; user: User }

export async function requireUser(): Promise<AuthedContext> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new UnauthorizedError()
  return { supabase, user }
}
