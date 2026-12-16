import { useEffect, useRef } from 'react'
import { Radio } from 'lucide-react'
import { attachTerminal, hasTerminal, useSessions, type ClaudeSession } from '@/lib/claudeSessions'
import { ContinueBar } from '@/components/claude/ContinueBar'

export function TerminalView({ session }: { session: ClaudeSession }) {
  // A saved terminal (from an earlier StashHub run) has no live terminal: show its last screen.
  if (!hasTerminal(session.id)) return <SavedTerminal session={session} />
  return <LiveTerminal session={session} />
}

function SavedTerminal({ session }: { session: ClaudeSession }) {
  const text = useSessions((s) => s.snapshots[session.id])
  return (
    <div className="flex h-full flex-col bg-[#0f1117]">
      <pre className="flex-1 min-h-0 overflow-auto whitespace-pre px-4 py-3 font-mono text-[13px] leading-[1.35] text-slate-400">
        {text || 'Nothing was saved from this terminal.'}
      </pre>
      <ContinueBar session={session} dark />
    </div>
  )
}

function LiveTerminal({ session }: { session: ClaudeSession }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => (host.current ? attachTerminal(session.id, host.current) : undefined), [session.id])

  return (
    <div className="flex h-full flex-col bg-[#0f1117]">
      {(session.remote || session.signIn) && (
        <div className="flex items-center gap-2 border-b border-white/10 px-4 py-2 text-xs text-slate-300">
          {session.remote ? (
            <>
              <Radio className="size-3.5 text-green-400" />
              Remote Control is on as <span className="font-medium text-white">{session.remote}</span>. Continue this
              session from claude.ai/code or the Claude app; the link is printed below.
            </>
          ) : (
            <>
              Signing in {session.accountLabel}: follow the steps below. A browser window opens for the Claude sign-in.
            </>
          )}
        </div>
      )}
      <div ref={host} className="flex-1 min-h-0 px-3 py-2" />
    </div>
  )
}
