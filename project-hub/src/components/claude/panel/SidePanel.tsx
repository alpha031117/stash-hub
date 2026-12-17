import { FileDiff, FolderOpen, Globe, SquareTerminal, X } from 'lucide-react'
import type { ClaudeSession } from '@/lib/claudeSessions'
import { SHORTCUTS, usePanel, type LaunchTool } from '@/lib/claudePanel'
import { FilesPanel } from '@/components/claude/panel/FilesPanel'
import { BrowserPanel } from '@/components/claude/panel/BrowserPanel'
import { ShellPanel } from '@/components/claude/panel/ShellPanel'
import { ChangesPanel } from '@/components/claude/panel/ChangesPanel'
import { cn } from '@/lib/utils'

const TOOLS: { tool: LaunchTool; icon: typeof Globe; name: string }[] = [
  { tool: 'files', icon: FolderOpen, name: 'Files' },
  { tool: 'browser', icon: Globe, name: 'Browser' },
  { tool: 'terminal', icon: SquareTerminal, name: 'Terminal' },
]

export function SidePanel({ session }: { session: ClaudeSession | null }) {
  const { tool, show, setOpen } = usePanel()
  const project = session?.project ?? null

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b px-2">
        {TOOLS.map(({ tool: t, icon: Icon, name }) => (
          <button
            key={t}
            type="button"
            onClick={() => show(t)}
            title={`${SHORTCUTS[t].label} (${SHORTCUTS[t].keys})`}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs',
              tool === t ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60',
            )}
          >
            <Icon className="size-3.5" />
            {name}
          </button>
        ))}
        <button
          type="button"
          onClick={() => show('changes')}
          title="Files Claude changed in this chat"
          className={cn(
            'flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs',
            tool === 'changes' ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60',
          )}
        >
          <FileDiff className="size-3.5" />
          Changes
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          title="Close the panel"
          className="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="flex-1 min-h-0">
        {tool === 'files' && <FilesPanel project={project} />}
        {tool === 'browser' && <BrowserPanel />}
        {tool === 'terminal' && <ShellPanel accountId={session?.accountId ?? 'main'} project={project} />}
        {tool === 'changes' && <ChangesPanel session={session} />}
        {!tool && <Launcher onPick={show} />}
      </div>
    </div>
  )
}

function Launcher({ onPick }: { onPick: (t: LaunchTool) => void }) {
  return (
    <div
      className="flex h-full items-center justify-center p-6"
      style={{
        backgroundImage:
          'radial-gradient(circle at center, color-mix(in oklab, var(--muted) 90%, transparent) 0, transparent 60%), radial-gradient(color-mix(in oklab, var(--foreground) 10%, transparent) 1px, transparent 1px)',
        backgroundSize: '100% 100%, 14px 14px',
      }}
    >
      <div className="w-full max-w-sm space-y-3">
        {TOOLS.map(({ tool: t, icon: Icon }) => (
          <button
            key={t}
            type="button"
            onClick={() => onPick(t)}
            className="flex w-full items-center gap-4 rounded-xl border bg-background p-3 text-left shadow-sm transition-shadow hover:shadow-md"
          >
            <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Icon className="size-5" />
            </span>
            <span>
              <span className="block text-sm font-medium">{SHORTCUTS[t].label}</span>
              <span className="block text-xs text-muted-foreground">{SHORTCUTS[t].keys}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
