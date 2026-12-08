'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { adoptSessionFromTokens, updatePassword } from '@/server/actions/auth'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

export function ResetPassword() {
  // null = no valid session (link invalid/expired); undefined = still checking.
  const [email, setEmail] = useState<string | null | undefined>(undefined)
  const loading = email === undefined
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function resolveSession() {
      // Links sent from the Supabase dashboard carry tokens in the URL hash;
      // hand them to the server so it can set the session cookie.
      const hash = new URLSearchParams(window.location.hash.slice(1))
      const accessToken = hash.get('access_token')
      const refreshToken = hash.get('refresh_token')
      if (accessToken && refreshToken) {
        await adoptSessionFromTokens(accessToken, refreshToken)
        window.history.replaceState(null, '', window.location.pathname)
      }
      // /auth/callback has already set the cookie for ?code= links.
      const res = await fetch('/api/me', { cache: 'no-store' })
      const me = res.ok ? ((await res.json()) as { email: string | null }) : null
      if (!cancelled) setEmail(me ? (me.email ?? '') : null)
    }
    void resolveSession()
    return () => {
      cancelled = true
    }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (password.length < 8) {
      setError('Use at least 8 characters.')
      return
    }
    if (password !== confirmation) {
      setError('The passwords do not match.')
      return
    }
    setSaving(true)
    try {
      const result = await updatePassword(password)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setPassword('')
      setConfirmation('')
      setSaved(true)
    } catch {
      setError('Could not update your password. Check your connection and try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{saved ? 'Password updated' : 'Set a new password'}</CardTitle>
          <CardDescription>
            {saved
              ? 'You can now sign in to StashHub with your new password.'
              : 'Choose a new password for your StashHub account.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p role="status">Checking your recovery link…</p>
          ) : saved ? (
            <Link href="/dashboard" className="underline">Continue to StashHub</Link>
          ) : email === null ? (
            <div className="space-y-4">
              <p role="alert">This recovery link is invalid or has expired. Request a new password recovery email, then open the latest link.</p>
              <Link href="/login" className="underline">Back to sign in</Link>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <p className="text-sm text-muted-foreground">{email}</p>
              <div className="space-y-2">
                <label htmlFor="new-password" className="text-sm font-medium">New password</label>
                <Input id="new-password" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} disabled={saving} />
              </div>
              <div className="space-y-2">
                <label htmlFor="confirm-password" className="text-sm font-medium">Confirm new password</label>
                <Input id="confirm-password" type="password" autoComplete="new-password" minLength={8} required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={saving} />
              </div>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <Button type="submit" className="w-full" disabled={saving}>{saving ? 'Updating…' : 'Update password'}</Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
