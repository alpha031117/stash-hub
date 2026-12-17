import { useEffect, useRef, useState } from 'react'
import { ChevronDown, GitFork, MessageSquare, MoreHorizontal, Pencil, Plus, Radio, SquareTerminal, Trash2 } from 'lucide-react'
import { closeSession, forkSession, isRunning, renameSession, useSessions, type ClaudeSession } from '@/lib/claudeSessions'
import { groupByProject, sessionLabel } from '@/lib/sessionGroups'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

// Sessions grouped under their project (the user's reference: a project
// heading that folds, its sessions under it, and a "…" menu on each row with
// Rename, Fork and Delete). Used by the Claude page's column and, when that
// column is folded away, by the app sidebar.

const FOLDED_KEY = 'stashhub-claude-folded-projects'

function useFoldedProjects() {
  const [folded, setFolded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const toggle = (key: string) =>
    setFolded((cur) => {
      const next = new Set(cur)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      localStorage.setItem(FOLDED_KEY, JSON.stringify([...next]))
      return next
    })
  return [folded, toggle] as const
}

function SessionIcon({ session: s }: { session: ClaudeSession }) {
  const cls = cn('size-4 shrink-0', s.remote && 'text-green-600')
  if (s.remote) return <Radio className={cls} />
  return s.kind === 'terminal' ? <SquareTerminal className={cls} /> : <MessageSquare className={cls} />
}

export function ProjectSessions({
  sessions,
  activeId,
  onOpen,
  onNew,
  compact = false,
}: {
  sessions: ClaudeSession[]
  activeId: string | null
  onOpen: (id: string) => void
  /** New session in a project (its id, or null for none). */
  onNew: (projectId: string | null) => void
  /** The app sidebar's tighter rows. */
  compact?: boolean
}) {
  const [folded, toggle] = useFoldedProjects()
  const groups = groupByProject(sessions)
  return (
    <div className="space-y-1">
      {groups.map((g) => {
        const open = !folded.has(g.key)
        // A folded project still shows its open session, so it never disappears.
        const visible = open ? g.sessions : g.sessions.filter((s) => s.id === activeId)
        return (
          <div key={g.key || 'none'}>
            <div className="group/head flex items-center gap-1 pr-1">
              <button
                type="button"
                onClick={() => toggle(g.key)}
                className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-2 py-1 text-left text-xs font-semibold text-muted-foreground hover:text-foreground"
                title={open ? `Fold ${g.name}` : `Show ${g.name}'s sessions`}
              >
                <span className="truncate">{g.name}</span>
                <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', !open && '-rotate-90')} />
                {!open && <span className="font-normal">{g.sessions.length}</span>}
              </button>
              <button
                type="button"
                onClick={() => onNew(g.key || null)}
                title={`New session in ${g.name}`}
                className="rounded p-1 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover/head:opacity-100 focus-visible:opacity-100"
              >
                <Plus className="size-3.5" />
              </button>
            </div>
            <div className="space-y-0.5">
              {visible.map((s) => (
                <SessionRow
                  key={s.id}
                  session={s}
                  active={s.id === activeId}
                  onOpen={() => onOpen(s.id)}
                  compact={compact}
                />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function SessionRow({
  session: s,
  active,
  onOpen,
  compact,
}: {
  session: ClaudeSession
  active: boolean
  onOpen: () => void
  compact: boolean
}) {
  const items = useSessions((st) => st.chats[s.id]?.items)
  const label = sessionLabel(s, items)
  const running = isRunning(s)
  const [renaming, setRenaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [forking, setForking] = useState(false)

  const fork = async () => {
    setError(null)
    setForking(true)
    try {
      await forkSession(s.id)
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setForking(false)
    }
  }

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        onClick={(e) => !renaming && !(e.target as HTMLElement).closest('button, [role=menu]') && onOpen()}
        onKeyDown={(e) => e.key === 'Enter' && !renaming && e.target === e.currentTarget && onOpen()}
        title={`${label} · ${s.accountLabel} · ${s.kind === 'chat' ? 'Chat' : s.signIn ? 'Sign-in' : 'Terminal'}${
          s.restored ? ' · saved' : running ? '' : ' · ended'
        }`}
        className={cn(
          'group flex cursor-pointer items-center gap-2 rounded-lg px-2',
          compact ? 'py-1' : 'py-1.5',
          active ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        )}
      >
        <SessionIcon session={s} />
        {renaming ? (
          <RenameInput
            initial={label}
            onDone={(t) => {
              if (t != null) renameSession(s.id, t)
              setRenaming(false)
            }}
          />
        ) : (
          <span className={cn('min-w-0 flex-1 truncate text-sm', active && 'font-medium')}>{label}</span>
        )}
        {running && !renaming && <span className="size-1.5 shrink-0 rounded-full bg-green-500" title="Running" />}
        {!renaming && (
          <DropdownMenu>
            <DropdownMenuTrigger
              title="Rename, fork or delete"
              className={cn(
                'shrink-0 rounded-md p-1 text-muted-foreground outline-none hover:bg-background hover:text-foreground data-[popup-open]:bg-background data-[popup-open]:opacity-100',
                active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
              )}
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onClick={() => setRenaming(true)}>
                <Pencil className="size-4" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!s.claudeSessionId || s.signIn || forking} onClick={() => void fork()}>
                <GitFork className="size-4" />
                Fork
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => void closeSession(s.id)}>
                <Trash2 className="size-4" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {error && <p className="px-2 pb-1 text-xs text-destructive">{error}</p>}
    </div>
  )
}

/** The row's name as a text box: Enter or leaving it saves, Escape cancels. */
function RenameInput({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const finish = (t: string | null) => {
    if (done.current) return
    done.current = true
    onDone(t)
  }
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  return (
    <input
      ref={ref}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) finish(value)
        if (e.key === 'Escape') finish(null)
      }}
      className="min-w-0 flex-1 rounded border bg-background px-1.5 py-0.5 text-sm text-foreground outline-none focus:border-foreground/30"
      aria-label="Session name"
    />
  )
}
