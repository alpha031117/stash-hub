import { useState } from 'react'
import { Loader2, Play } from 'lucide-react'
import { continueSession, type ClaudeSession } from '@/lib/claudeSessions'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** Shown for a session with no process behind it: saved from an earlier run, or ended. */
export function ContinueBar({ session, dark = false }: { session: ClaudeSession; dark?: boolean }) {
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canContinue = !!session.claudeSessionId

  const go = async () => {
    setStarting(true)
    setError(null)
    try {
      await continueSession(session.id)
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
      setStarting(false)
    }
  }

  return (
    <div className={cn('border-t px-4 py-3', dark ? 'border-white/10 text-slate-300' : 'bg-muted/30')}>
      <div className="mx-auto flex max-w-3xl items-center gap-3 text-sm">
        <span className={cn('flex-1', dark ? '' : 'text-muted-foreground')}>
          {session.restored ? 'Saved from your last StashHub session.' : 'This session has ended.'}{' '}
          {canContinue
            ? `Continue it as ${session.accountLabel}${session.project ? ` in ${session.project.name}` : ''}: Claude Code remembers the conversation.`
            : "It can't be continued."}
        </span>
        {canContinue && (
          <Button onClick={() => void go()} disabled={starting}>
            {starting ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
            Continue
          </Button>
        )}
      </div>
      {error && <p className="mx-auto mt-2 max-w-3xl text-xs text-destructive">{error}</p>}
    </div>
  )
}
