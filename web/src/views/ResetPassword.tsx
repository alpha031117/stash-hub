'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { resetPassword } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

/** Opened from a reset link: /reset-password?token=… (see /forgot-password). */
export function ResetPassword() {
  const token = useSearchParams().get('token')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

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
    const result = await resetPassword(token!, password)
    setSaving(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setPassword('')
    setConfirmation('')
    setSaved(true)
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{saved ? 'Password updated' : 'Set a new password'}</CardTitle>
          <CardDescription>
            {saved
              ? 'Your password is changed and you are signed in. Other sessions were signed out.'
              : 'Choose a new password for your StashHub account.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {saved ? (
            <Link href="/dashboard" className="underline">Continue to StashHub</Link>
          ) : !token ? (
            <div className="space-y-4">
              <p role="alert">This reset link is incomplete. Request a new one and open the latest link.</p>
              <Link href="/forgot-password" className="underline">Request a new link</Link>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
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
