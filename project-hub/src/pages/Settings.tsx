import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Bot, Brain, Calendar, Check, KeyRound, Loader2, RefreshCw, Unlink, Building2 } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { useAuth } from '@/hooks/useAuth'
import { ClaudeAgentSetupCard } from '@/components/settings/ClaudeAgentSetupCard'
import { StashFolderCard } from '@/components/settings/StashFolderCard'
import { useUiStore } from '@/stores/uiStore'
import { useCompanies } from '@/hooks/useCompanies'
import {
  useGoogleConnected,
  useGoogleConnect,
  useGoogleDisconnect,
} from '@/hooks/useGoogleCalendar'
import { inTauriApp, useCcStatus } from '@/hooks/useClaudeCode'
import { useRagStatus, useUpdateAll, useReindex, useRagEvents } from '@/hooks/useMavisRag'

function GoogleCalendarCard() {
  const { data: connected = false, isLoading: checkingConnection } = useGoogleConnected()
  const { connect, isConnecting, error } = useGoogleConnect()
  const disconnect = useGoogleDisconnect()

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Calendar className="size-4" />
          Google Calendar
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Connect this company's Google account to see upcoming meetings on the dashboard.
        </p>

        {checkingConnection ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : connected ? (
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-sm text-green-600 font-medium">
              <Check className="size-4" />
              Connected
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => disconnect.mutate()}
              disabled={disconnect.isPending}
            >
              <Unlink className="size-3.5 mr-1.5" />
              Disconnect
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <Button onClick={connect} disabled={isConnecting} size="sm">
              {isConnecting ? (
                <>
                  <Loader2 className="size-3.5 mr-1.5 animate-spin" />
                  Waiting for Google…
                </>
              ) : (
                'Connect Google Calendar'
              )}
            </Button>
            {(!import.meta.env.VITE_GOOGLE_CLIENT_ID || !import.meta.env.VITE_GOOGLE_CLIENT_SECRET) && (
              <p className="text-xs text-amber-600">
                Add <code className="bg-muted px-1 rounded">VITE_GOOGLE_CLIENT_ID</code> and{' '}
                <code className="bg-muted px-1 rounded">VITE_GOOGLE_CLIENT_SECRET</code> to{' '}
                <code className="bg-muted px-1 rounded">.env.local</code>.
              </p>
            )}
          </div>
        )}

        {error && <p className="text-xs text-destructive">{error}</p>}
        {disconnect.isError && (
          <p className="text-xs text-destructive">
            Disconnect failed: {disconnect.error instanceof Error ? disconnect.error.message : String(disconnect.error)}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

// Claude Code is a machine-global integration (reads ~/.claude locally), so it
// renders regardless of the active company — unlike the Google card above.
function ClaudeCodeCard() {
  const { data: status, isLoading, isError, error } = useCcStatus()

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Bot className="size-4" />
          Claude Code
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Reads your local Claude Code activity from{' '}
          <code className="bg-muted px-1 rounded">~/.claude</code>. View it on the Claude's Session
          page.
        </p>

        {!inTauriApp ? (
          <p className="text-xs text-muted-foreground">
            Only available in the desktop app — the browser preview can't read local files.
          </p>
        ) : isLoading ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : isError ? (
          <p className="text-sm text-destructive">
            Couldn't check: {error instanceof Error ? error.message : String(error)}
          </p>
        ) : status?.available ? (
          <div className="space-y-1">
            <span className="flex items-center gap-1.5 text-sm text-green-600 font-medium">
              <Check className="size-4" />
              Connected
            </span>
            <p className="text-xs text-muted-foreground">
              {status.projectCount} project{status.projectCount === 1 ? '' : 's'} found ·{' '}
              {status.mavisInstalled ? 'Mavis brain detected' : 'no Mavis brain'}
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Not detected — no <code className="bg-muted px-1 rounded">~/.claude</code> directory on
            this machine.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

function MavisRagCard() {
  const { data: status, isLoading, isError, refetch } = useRagStatus()
  const updateAll = useUpdateAll()
  const reindex = useReindex()
  const [syncingProject, setSyncingProject] = useState<string | null>(null)

  useRagEvents((evt) => {
    if (evt.type === 'sync_started') setSyncingProject(evt.project)
    if (evt.type === 'sync_done' || evt.type === 'error') {
      setSyncingProject(null)
      refetch()
    }
  })

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Brain className="size-4" />
          Stash RAG
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Local vector index of your brain. Powers the{' '}
          <code className="bg-muted px-1 rounded">/chat</code> page.
        </p>

        {isLoading ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : isError ? (
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">Service not running.</p>
            <p className="text-xs text-muted-foreground">
              Start with{' '}
              <code className="bg-muted px-1 rounded">python -m stash_rag serve</code> in{' '}
              <code className="bg-muted px-1 rounded">C:\Users\alpha\Documents\Stash\stash-rag</code> · brain at{' '}
              <code className="bg-muted px-1 rounded">C:\Users\alpha\MavisCode</code>.
            </p>
          </div>
        ) : status ? (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-sm text-green-600 font-medium">
              <Check className="size-4" />
              Connected
            </div>
            <p className="text-xs text-muted-foreground">
              {status.chunks} chunks · {status.checkpoints} checkpoints · {status.files} files
              {status.last_indexed_at && (
                <> · last indexed {new Date(status.last_indexed_at).toLocaleString()}</>
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              Brain: {status.brain_found ? status.brain_root : 'not found'} ·{' '}
              {status.embedding_model}
            </p>
            {status.watching.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Watching: {status.watching.join(', ')}
              </p>
            )}
            {syncingProject && (
              <p className="text-xs text-amber-600 flex items-center gap-1">
                <Loader2 className="size-3 animate-spin" />
                Updating {syncingProject}…
              </p>
            )}
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => updateAll.mutate()}
                disabled={updateAll.isPending || reindex.isPending}
              >
                {updateAll.isPending ? (
                  <Loader2 className="size-3.5 mr-1.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5 mr-1.5" />
                )}
                Sync All
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => reindex.mutate()}
                disabled={updateAll.isPending || reindex.isPending}
              >
                {reindex.isPending ? (
                  <Loader2 className="size-3.5 mr-1.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5 mr-1.5" />
                )}
                Re-index
              </Button>
            </div>
            {(updateAll.isSuccess || reindex.isSuccess) && (
              <p className="text-xs text-green-600">Done.</p>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

const passwordSchema = z
  .object({
    current: z.string().min(1, 'Required'),
    next: z.string().min(8, 'At least 8 characters'),
    confirm: z.string(),
  })
  .refine((v) => v.next === v.confirm, { path: ['confirm'], message: "Passwords don't match" })
  .refine((v) => v.next !== v.current, { path: ['next'], message: 'Choose a different password' })

type PasswordValues = z.infer<typeof passwordSchema>

function AccountCard() {
  const email = useAuth((s) => s.session?.user.email)
  const changePassword = useAuth((s) => s.changePassword)
  const [done, setDone] = useState(false)
  const form = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { current: '', next: '', confirm: '' },
  })

  const onSubmit = async (values: PasswordValues) => {
    setDone(false)
    const { error } = await changePassword(values.current, values.next)
    if (error) {
      form.setError(error.message.includes('Current password') ? 'current' : 'root', { message: error.message })
      return
    }
    form.reset()
    setDone(true)
  }

  const field = (name: keyof PasswordValues, label: string, autoComplete: string) => (
    <FormField
      control={form.control}
      name={name}
      render={({ field: f }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input type="password" autoComplete={autoComplete} {...f} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  )

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <KeyRound className="size-4" />
          Account
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{email}</span>
        </p>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-3">
            {field('current', 'Current password', 'current-password')}
            {field('next', 'New password', 'new-password')}
            {field('confirm', 'Confirm new password', 'new-password')}
            {form.formState.errors.root && (
              <p className="text-xs text-destructive">{form.formState.errors.root.message}</p>
            )}
            <div className="flex items-center gap-3">
              <Button type="submit" size="sm" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting && <Loader2 className="size-3.5 mr-1.5 animate-spin" />}
                Change password
              </Button>
              {done && (
                <span className="flex items-center gap-1.5 text-sm text-green-600 font-medium">
                  <Check className="size-4" />
                  Password updated
                </span>
              )}
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}

export function Settings() {
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)
  const { data: companies = [] } = useCompanies()
  const activeCompany = companies.find((c) => c.id === activeCompanyId)

  return (
    <div className="space-y-6 max-w-xl">
      <h1 className="text-xl font-semibold">Settings</h1>

      <AccountCard />

      {!activeCompanyId ? (
        <div className="flex items-center gap-3 p-4 rounded-lg border border-dashed text-sm text-muted-foreground">
          <Building2 className="size-5 shrink-0" />
          Select a company from the sidebar to configure per-company integrations.
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {activeCompany?.color && (
              <span
                className="size-2.5 rounded-full shrink-0"
                style={{ background: activeCompany.color }}
              />
            )}
            Configuring: <span className="font-medium text-foreground">{activeCompany?.name}</span>
          </div>

          <GoogleCalendarCard />
        </>
      )}

      <ClaudeCodeCard />
      <StashFolderCard />
      <ClaudeAgentSetupCard />
      <MavisRagCard />
    </div>
  )
}
