import { useState } from 'react'
import { Check, Circle, Copy, ExternalLink, GitPullRequest, KeyRound, Loader2, Puzzle, RefreshCw, Wand2 } from 'lucide-react'
import { open as openUrl } from '@tauri-apps/plugin-shell'
import { isTauri } from '@tauri-apps/api/core'
import { useAuth } from '@/hooks/useAuth'
import { useAgentSetupStatus, useConnectGithubMcp, useSignInCli } from '@/hooks/useAgentSetup'
import { useQueryClient } from '@tanstack/react-query'
import {
  checkMergedPrs,
  useGhTokenFromClaude,
  useGhTokenStatus,
  useMergeWatchStore,
  useSaveGhToken,
} from '@/hooks/useMergeWatcher'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new'
const INSTALL_CMD = 'cd project-hub && npm run skill:install'

function Step({
  n,
  icon: Icon,
  title,
  done,
  detail,
  children,
}: {
  n: number
  icon: React.ComponentType<{ className?: string }>
  title: string
  done: boolean
  detail?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <div className="rounded-md border p-3 space-y-2">
      <div className="flex items-center gap-2">
        {done ? <Check className="size-4 text-green-600" /> : <Circle className="size-4 text-muted-foreground" />}
        <Icon className="size-3.5 text-muted-foreground" />
        <span className="text-sm font-medium">
          {n}. {title}
        </span>
        <span className={done ? 'ml-auto text-xs text-green-600 font-medium' : 'ml-auto text-xs text-amber-600'}>
          {done ? 'Done' : 'To do'}
        </span>
      </div>
      {detail && <div className="text-xs text-muted-foreground pl-6">{detail}</div>}
      {children && <div className="pl-6 space-y-2">{children}</div>}
    </div>
  )
}

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2">
      <code className="flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{text}</code>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={async () => {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        }}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </Button>
    </div>
  )
}

function CliSignIn({ again }: { again: boolean }) {
  const appEmail = useAuth((s) => s.session?.user.email ?? '')
  const signIn = useSignInCli()
  const [email, setEmail] = useState(appEmail)
  const [password, setPassword] = useState('')
  const [open, setOpen] = useState(!again)

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Sign in again
      </Button>
    )
  }
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault()
        await signIn.mutateAsync({ email, password })
        setPassword('')
        if (again) setOpen(false)
      }}
    >
      <div className="grid grid-cols-2 gap-2">
        <Input type="email" placeholder="Email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Input
          type="password"
          placeholder="StashHub password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Creates a separate session for Claude (saved in <code>~/.stashhub/</code>), so it can read and update your board.
        Your sign-in here is not affected.
      </p>
      <Button type="submit" size="sm" disabled={!email || !password || signIn.isPending}>
        {signIn.isPending && <Loader2 className="size-3.5 animate-spin" />}
        Sign Claude in
      </Button>
      {signIn.error && <p className="text-xs text-destructive">{signIn.error.message}</p>}
    </form>
  )
}

function GithubConnect({ again }: { again: boolean }) {
  const connect = useConnectGithubMcp()
  const saveForApp = useSaveGhToken()
  const [token, setToken] = useState('')
  const [readOnly, setReadOnly] = useState(false)
  const [open, setOpen] = useState(!again)

  if (!open) {
    return (
      <div className="flex items-center gap-2">
        {connect.data && <span className="text-xs text-muted-foreground">Connected as {connect.data}.</span>}
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          Replace token
        </Button>
      </div>
    )
  }
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault()
        await connect.mutateAsync({ token, readOnly })
        await saveForApp.mutateAsync(token)
        setToken('')
        setOpen(false)
      }}
    >
      <details open className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">How to create the GitHub token</summary>
        <ol className="mt-2 list-decimal pl-4 space-y-1.5">
          <li>
            <button type="button" className="inline-flex items-center gap-1 underline text-foreground" onClick={() => openUrl(TOKEN_URL)}>
              Open GitHub's “New fine-grained personal access token” page <ExternalLink className="size-3" />
            </button>{' '}
            (GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token).
          </li>
          <li>
            <b>Token name:</b> e.g. <code>Claude – StashHub</code>. <b>Expiration:</b> your choice (e.g. 90 days); when it
            expires, connect a new one here.
          </li>
          <li>
            <b>Resource owner:</b> the account or organization that owns the repos. Organization tokens may need an owner's
            approval before they work.
          </li>
          <li>
            <b>Repository access:</b> <i>Only select repositories</i> → pick the repos you work on in StashHub.
          </li>
          <li>
            <b>Permissions</b> → repository permissions (in newer GitHub: <i>Add permissions</i> → Repositories):
            <ul className="mt-1 list-disc pl-4 space-y-0.5">
              <li>
                <b>Pull requests: Read and write</b>: needed for Claude to <i>open</i> PRs. Read-only is enough if you tick
                read-only below.
              </li>
              <li>
                <b>Contents: Read-only</b>: commits and branches.
              </li>
              <li>
                <b>Issues: Read-only</b>: optional.
              </li>
              <li>
                <b>Metadata: Read-only</b>: required; GitHub adds it automatically.
              </li>
            </ul>
          </li>
          <li>
            <b>Generate token</b>, then copy it right away: GitHub shows it only once. Paste it below.
          </li>
        </ol>
        <p className="mt-2">
          Already have a token with read-only pull requests? Edit it on GitHub and set Pull requests to Read and write. The
          token itself doesn't change, so there's nothing to paste again.
        </p>
      </details>
      <Input
        type="password"
        placeholder="github_pat_…"
        autoComplete="off"
        value={token}
        onChange={(e) => setToken(e.target.value)}
      />
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
        Read-only: Claude can check PRs but not open or comment on them
      </label>
      <p className="text-xs text-muted-foreground">
        One token for both: Claude Code keeps it in its user config (<code>~/.claude.json</code>), and StashHub keeps a
        copy in Windows Credential Manager to close tasks when their PR merges.
      </p>
      <Button type="submit" size="sm" disabled={!token.trim() || connect.isPending || saveForApp.isPending}>
        {(connect.isPending || saveForApp.isPending) && <Loader2 className="size-3.5 animate-spin" />}
        Connect GitHub
      </Button>
      {connect.error && <p className="text-xs text-destructive">{String(connect.error)}</p>}
      {saveForApp.error && <p className="text-xs text-destructive">{String(saveForApp.error)}</p>}
    </form>
  )
}

/** Inside step 3: StashHub's own use of the token (closing tasks when PRs merge). */
function AutoCloseStatus() {
  const qc = useQueryClient()
  const token = useGhTokenStatus()
  const fromClaude = useGhTokenFromClaude()
  const watch = useMergeWatchStore()

  if (!token.data) return null
  if (!token.data.set) {
    return (
      <div className="space-y-1">
        <Button variant="outline" size="sm" onClick={() => fromClaude.mutate()} disabled={fromClaude.isPending}>
          {fromClaude.isPending && <Loader2 className="size-3.5 animate-spin" />}
          Let StashHub use this token too
        </Button>
        <p className="text-xs text-muted-foreground">So it can close tasks when their PR merges, with no Claude session.</p>
        {fromClaude.error && <p className="text-xs text-destructive">{String(fromClaude.error)}</p>}
      </div>
    )
  }

  const last = watch.lastCheckedAt ? new Date(watch.lastCheckedAt).toLocaleTimeString() : null
  const result = watch.lastResult
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {watch.running
          ? 'Checking PRs…'
          : last
            ? `Last PR check ${last}: ${result?.checkedPrs ?? 0} open PR(s)${result?.merged ? `, ${result.merged} task(s) closed` : ''}${result?.closed ? `, ${result.closed} flagged (PR closed)` : ''}.`
            : 'PRs not checked yet.'}
      </p>
      {watch.error && <p className="text-xs text-destructive">{watch.error}</p>}
      <Button variant="outline" size="sm" onClick={() => checkMergedPrs(qc)} disabled={watch.running}>
        <RefreshCw className={watch.running ? 'size-3.5 animate-spin' : 'size-3.5'} />
        Check PRs now
      </Button>
    </div>
  )
}

export function ClaudeAgentSetupCard() {
  const status = useAgentSetupStatus()
  const s = status.data
  const appToken = useGhTokenStatus().data
  const githubDone = !!s?.githubMcp && !!appToken?.set

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Wand2 className="size-4" />
          Claude agent setup
          {isTauri() && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              onClick={() => status.refetch()}
              disabled={status.isFetching}
              aria-label="Check again"
            >
              <RefreshCw className={status.isFetching ? 'size-3.5 animate-spin' : 'size-3.5'} />
            </Button>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Lets Claude Code (CLI or desktop app) load each project's brief, plan and memory, update your board, and check
          pull requests on GitHub.
        </p>

        {!isTauri() ? (
          <p className="text-xs text-muted-foreground">Only available in the desktop app.</p>
        ) : status.isLoading ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : status.isError || !s ? (
          <p className="text-sm text-destructive">Couldn't check: {String(status.error)}</p>
        ) : (
          <>
            {!s.claudeInstalled && (
              <p className="text-xs text-amber-600">
                Claude Code isn't installed on this machine (the <code>claude</code> command wasn't found). Install it from
                claude.com/code first.
              </p>
            )}

            <Step
              n={1}
              icon={Puzzle}
              title="Stash skill & session hooks"
              done={s.skillInstalled && s.hooksInstalled}
              detail={
                s.skillInstalled && s.hooksInstalled
                  ? 'Installed. Claude detects the project at the start of every session.'
                  : 'In the StashHub source folder, run this once in a terminal:'
              }
            >
              {!(s.skillInstalled && s.hooksInstalled) && <CopyLine text={INSTALL_CMD} />}
            </Step>

            <Step
              n={2}
              icon={KeyRound}
              title="StashHub sign-in for Claude"
              done={s.cliSignedIn}
              detail={s.cliSignedIn ? `Signed in as ${s.cliEmail ?? 'unknown'}.` : undefined}
            >
              <CliSignIn key={String(s.cliSignedIn)} again={s.cliSignedIn} />
            </Step>

            <Step
              n={3}
              icon={GitPullRequest}
              title="GitHub access"
              done={githubDone}
              detail={
                githubDone
                  ? `Connected as ${appToken?.login}. Claude can read pull requests (including private repos) and confirm merges, and StashHub checks linked PRs every 5 minutes and closes tasks when they merge.`
                  : s.githubMcp
                    ? 'Claude is connected. StashHub needs the same token to close tasks when their PR merges.'
                    : 'One token lets Claude check pull requests (including private repos) and lets StashHub close tasks when their PR merges.'
              }
            >
              {s.githubMcp && <AutoCloseStatus />}
              {s.claudeInstalled && <GithubConnect key={String(s.githubMcp)} again={s.githubMcp} />}
            </Step>

            <p className="text-xs text-muted-foreground">
              Restart open Claude Code sessions after a change; new sessions pick it up automatically.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
