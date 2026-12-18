import { Loader2 } from 'lucide-react'
import { isRunning, useSessions, type ClaudeSession } from '@/lib/claudeSessions'
import { cn } from '@/lib/utils'

/**
 * A session row's status: a spinner while its chat is working on a reply (any
 * session, not only the one on screen), a green dot while it runs, nothing once
 * it has ended. `busy` is cleared by the turn's result, an error or the process ending.
 */
export function StatusDot({ session, className }: { session: ClaudeSession; className?: string }) {
  const busy = useSessions((st) => !!st.chats[session.id]?.busy)
  if (!isRunning(session)) return null
  if (busy) {
    return (
      <span title="Working" role="status" aria-label="Working" className={cn('flex shrink-0', className)}>
        <Loader2 className="size-3 animate-spin text-green-600 dark:text-green-500" />
      </span>
    )
  }
  return <span className={cn('size-1.5 shrink-0 rounded-full bg-green-500', className)} title="Running" />
}
