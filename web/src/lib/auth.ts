// Auth calls to the FastAPI backend. They return a result object instead of
// throwing, so forms can show the server's message inline.

import { apiSend } from '@/lib/api'

export type Result<T = void> = { ok: true; data: T } | { ok: false; error: string }

async function attempt<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export const signIn = (email: string, password: string) =>
  attempt(async () => {
    await apiSend('POST', '/api/auth/signin', { email, password })
  })

export const signUp = (email: string, password: string) =>
  attempt(() => apiSend<{ needsConfirmation: boolean }>('POST', '/api/auth/signup', { email, password }))

export const signOut = () =>
  attempt(async () => {
    await apiSend('POST', '/api/auth/signout')
  })

export const requestPasswordReset = (email: string) =>
  attempt(async () => {
    await apiSend('POST', '/api/auth/forgot-password', { email })
  })

/** Sets a new password with the token from a reset link; signs the user in. */
export const resetPassword = (token: string, password: string) =>
  attempt(async () => {
    await apiSend('POST', '/api/auth/reset-password', { token, password })
  })
