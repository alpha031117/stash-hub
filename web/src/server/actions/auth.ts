'use server'

import { headers } from 'next/headers'
import { createClient } from '@/server/supabase'
import { runAction } from '@/server/action'
import { errorMessage } from '@/server/http'
import type { ActionResult } from '@/lib/api'

// Auth actions. Sign-in/up/reset run without a session, so they use
// createClient() directly instead of runAction (which requires a user).

async function publicAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
}

async function origin() {
  const h = await headers()
  return h.get('origin') ?? `http://${h.get('host') ?? 'localhost:3100'}`
}

export async function signIn(email: string, password: string) {
  return publicAction(async () => {
    const supabase = await createClient()
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw error
  })
}

/** Returns whether the user must confirm their email before signing in. */
export async function signUp(email: string, password: string) {
  return publicAction(async () => {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${await origin()}/auth/callback?next=/dashboard` },
    })
    if (error) throw error
    return { needsConfirmation: !data.session }
  })
}

export async function signOut() {
  return publicAction(async () => {
    const supabase = await createClient()
    await supabase.auth.signOut()
  })
}

export async function requestPasswordReset(email: string) {
  return publicAction(async () => {
    const supabase = await createClient()
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${await origin()}/auth/callback?next=/reset-password`,
    })
    if (error) throw error
  })
}

/**
 * For recovery links that put tokens in the URL hash (e.g. "Send password
 * recovery" from the Supabase dashboard): the browser hands them over and the
 * server turns them into the session cookie.
 */
export async function adoptSessionFromTokens(accessToken: string, refreshToken: string) {
  return publicAction(async () => {
    const supabase = await createClient()
    const { error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    })
    if (error) throw error
  })
}

export async function updatePassword(password: string) {
  return runAction(async ({ supabase }) => {
    const { error } = await supabase.auth.updateUser({ password })
    if (error) throw error
  })
}
