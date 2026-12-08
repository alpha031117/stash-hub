import { create } from 'zustand'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'

const recoveryKey = 'stashhub-password-recovery'
const recoveryParams = new URLSearchParams(window.location.hash.slice(1))
const recoveryRequested = recoveryParams.get('type') === 'recovery'
  || recoveryParams.has('error_description')
if (recoveryRequested) sessionStorage.setItem(recoveryKey, 'true')

type AuthState = {
  session: Session | null
  loading: boolean
  passwordRecovery: boolean
  finishPasswordRecovery: () => void
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>
  signUp: (email: string, password: string) => Promise<{ error: Error | null }>
  signOut: () => Promise<void>
  init: () => Promise<void>
}

export const useAuth = create<AuthState>((set) => ({
  session: null,
  loading: true,
  passwordRecovery: sessionStorage.getItem(recoveryKey) === 'true',
  finishPasswordRecovery: () => {
    sessionStorage.removeItem(recoveryKey)
    set({ passwordRecovery: false })
  },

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

  init: async () => {
    // Subscribe before getSession resolves so the initial recovery event is caught.
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        sessionStorage.setItem(recoveryKey, 'true')
        set({ passwordRecovery: true })
      } else if (event === 'SIGNED_OUT') {
        sessionStorage.removeItem(recoveryKey)
        set({ passwordRecovery: false })
      }
      set({ session })
    })
    const { data } = await supabase.auth.getSession()
    set({ session: data.session, loading: false })
  },
}))
