'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { requestPasswordReset } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

export function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [sending, setSending] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setSending(true)
    const result = await requestPasswordReset(email)
    setSending(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setSentTo(email)
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Reset your password</CardTitle>
          <CardDescription>
            {sentTo
              ? `If ${sentTo} has an account, a reset link was written to the API server's log (there is no mail server on a local install).`
              : "We'll create a link to set a new password."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {sentTo ? (
            <Link href="/login" className="underline text-sm">Back to sign in</Link>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-2">
                <label htmlFor="reset-email" className="text-sm font-medium">Email</label>
                <Input id="reset-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={sending} />
              </div>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <Button type="submit" className="w-full" disabled={sending}>{sending ? 'Sending…' : 'Send reset link'}</Button>
              <p className="text-sm text-muted-foreground text-center">
                <Link href="/login" className="underline">Back to sign in</Link>
              </p>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
