import { create } from 'zustand'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'

type AuthState = {
  session: Session | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>
  signUp: (email: string, password: string) => Promise<{ error: Error | null }>
  signOut: () => Promise<void>
  changePassword: (current: string, next: string) => Promise<{ error: Error | null }>
  init: () => Promise<void>
}

export const useAuth = create<AuthState>((set, get) => ({
  session: null,
  loading: true,

  signIn: async (email, password) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    return { error }
  },

  signUp: async (email, password) => {
    const { error } = await supabase.auth.signUp({ email, password })
    return { error }
  },

  signOut: async () => {
    await supabase.auth.signOut()
  },

  changePassword: async (current, next) => {
    const email = get().session?.user.email
    if (!email) return { error: new Error('Not signed in') }
    // Re-check the current password first. It stops a change from an unlocked
    // session, and the fresh sign-in satisfies Supabase's "secure password
    // change" (which otherwise demands a recent login).
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: current })
    if (signInError) return { error: new Error('Current password is incorrect') }
    const { error } = await supabase.auth.updateUser({ password: next })
    return { error }
  },

  init: async () => {
    const { data } = await supabase.auth.getSession()
    set({ session: data.session, loading: false })
    supabase.auth.onAuthStateChange((_event, session) => {
      set({ session })
    })
  },
}))
