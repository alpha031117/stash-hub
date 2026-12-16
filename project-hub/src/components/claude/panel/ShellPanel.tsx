import { useEffect, useRef, useState } from 'react'
import { RotateCw, SquareTerminal } from 'lucide-react'
import { attachTerminal, openShell } from '@/lib/claudeSessions'
import type { PmProject } from '@/hooks/useProjectMemory'

// A plain terminal (PowerShell) in the session's project folder, as the
// session's account (so `claude` typed here runs as that account too).

export function ShellPanel({ accountId, project }: { accountId: string; project: PmProject | null }) {
  const host = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    let alive = true
    let detach = () => {}
    openShell(accountId, project, generation > 0)
      .then((id) => {
        if (alive && host.current) detach = attachTerminal(id, host.current)
      })
      .catch((e) => alive && setError(String(e)))
    return () => {
      alive = false
      detach()
    }
  }, [accountId, project, generation])

  return (
    <div className="flex h-full flex-col bg-[#0f1117]">
      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-1.5 text-xs text-slate-300">
        <SquareTerminal className="size-3.5" />
        <span className="min-w-0 flex-1 truncate">{project ? project.name : 'Home folder'}</span>
        <button
          type="button"
          onClick={() => {
            setError(null)
            setGeneration((g) => g + 1)
          }}
          title="New terminal"
          className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"
        >
          <RotateCw className="size-3.5" />
        </button>
      </div>
      {error && <p className="px-3 py-2 text-xs text-red-400">{error}</p>}
      <div ref={host} className="flex-1 min-h-0 px-2 py-1" />
    </div>
  )
}
