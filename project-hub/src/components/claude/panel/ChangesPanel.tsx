import { useEffect, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { invoke } from '@tauri-apps/api/core'
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, FileDiff, FilePlus2 } from 'lucide-react'
import { useSessions, type ClaudeSession } from '@/lib/claudeSessions'
import { usePanel } from '@/lib/claudePanel'
import { chatEdits, diffRows, editStats, relativeTo, type DiffRow, type EditItem } from '@/lib/fileDiff'
import { projectArg } from '@/hooks/useProjectMemory'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

// The files Claude changed in this chat. The panel opens here by itself when
// an edit lands (claudeSessions.ts → showChange); each change shows the whole
// file with added lines in green and removed lines in red where they were.

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

export function ChangesPanel({ session }: { session: ClaudeSession | null }) {
  const items = useSessions((s) => (session ? s.chats[session.id]?.items : undefined))
  const change = usePanel((p) => p.change)
  const showChange = usePanel((p) => p.showChange)
  const edits = useMemo(() => chatEdits(items ?? []), [items])
  const project = session?.project ?? null
  const root = useQuery({
    queryKey: ['ws-root', project?.id, project?.local_path],
    enabled: !!project,
    queryFn: () => invoke<string>('ws_root', { project: projectArg(project!) }),
  })

  if (!session || !edits.length) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <FileDiff className="size-6" />
        {session ? "Claude hasn't changed any files in this chat yet." : 'Open a chat to see the files Claude changed.'}
        <span className="text-xs">When it edits one, the file opens here with the change marked.</span>
      </div>
    )
  }

  const picked = change?.sessionId === session.id ? edits.findIndex((e) => e.key === change.key) : -1
  const index = picked >= 0 ? picked : edits.length - 1
  const edit = edits[index]
  const go = (i: number) => showChange(session.id, edits[i].key)
  const rel = root.data ? relativeTo(root.data, edit.result.edit.filePath) : null

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b px-2 py-1.5 text-xs">
        <button
          type="button"
          disabled={index === 0}
          onClick={() => go(index - 1)}
          title="Previous change"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          <ChevronLeft className="size-4" />
        </button>
        <button
          type="button"
          disabled={index === edits.length - 1}
          onClick={() => go(index + 1)}
          title="Next change"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          <ChevronRight className="size-4" />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-1 text-left outline-none hover:bg-muted data-[popup-open]:bg-muted"
            title={edit.result.edit.filePath}
          >
            <EditTitle edit={edit} />
            <span className="shrink-0 text-muted-foreground">
              {index + 1} of {edits.length}
            </span>
            <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-[min(24rem,var(--available-height))] w-80 overflow-y-auto">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Files Claude changed in this chat</DropdownMenuLabel>
              {edits
                .map((e, i) => ({ e, i }))
                .reverse()
                .map(({ e, i }) => (
                  <DropdownMenuItem key={e.key} onClick={() => go(i)} className={cn(i === index && 'bg-muted')}>
                    <EditTitle edit={e} />
                  </DropdownMenuItem>
                ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {rel != null && project && (
          <button
            type="button"
            onClick={() => void invoke('ws_open', { project: projectArg(project), rel })}
            title="Open with its default app"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ExternalLink className="size-3.5" />
          </button>
        )}
      </div>
      <div className="truncate border-b bg-muted/30 px-3 py-1 font-mono text-[11px] text-muted-foreground" title={edit.result.edit.filePath}>
        {rel || edit.result.edit.filePath}
      </div>
      <DiffView key={edit.key} edit={edit} />
    </div>
  )
}

function EditTitle({ edit }: { edit: EditItem }) {
  const e = edit.result.edit
  const { added, removed } = editStats(e)
  const Icon = e.kind === 'create' ? FilePlus2 : FileDiff
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate font-medium">{base(e.filePath)}</span>
      {e.kind === 'create' && <span className="shrink-0 text-muted-foreground">new</span>}
      <span className="shrink-0 font-mono text-green-700 dark:text-green-500">+{added}</span>
      <span className="shrink-0 font-mono text-red-700 dark:text-red-400">−{removed}</span>
    </span>
  )
}

const ROW: Record<Exclude<DiffRow['kind'], 'gap'>, string> = {
  same: '',
  add: 'bg-green-500/12 dark:bg-green-500/15',
  del: 'bg-red-500/12 dark:bg-red-500/15',
}
const MARK = { same: ' ', add: '+', del: '−' }

function DiffView({ edit }: { edit: EditItem }) {
  const rows = useMemo(() => diffRows(edit.result.edit), [edit])
  const first = useRef<HTMLTableRowElement>(null)
  const firstChange = rows.findIndex((r) => r.kind === 'add' || r.kind === 'del')

  // Bring the change into view, with a few lines above it.
  useEffect(() => {
    const el = first.current
    const box = el?.closest('[data-diff-scroll]')
    if (el && box)
      box.scrollTop = Math.max(0, el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 60)
  }, [edit])

  return (
    <div data-diff-scroll className="relative flex-1 min-h-0 overflow-auto">
      {edit.result.edit.original == null && edit.result.edit.kind === 'update' && (
        <p className="border-b px-3 py-1.5 text-[11px] text-muted-foreground">
          Only the changed lines: the rest of the file isn't kept once StashHub restarts.
        </p>
      )}
      <table className="w-full border-collapse font-mono text-[12px] leading-[1.55]">
        <tbody>
          {rows.map((r, i) =>
            r.kind === 'gap' ? (
              <tr key={i} className="bg-muted/40 text-muted-foreground">
                <td colSpan={4} className="px-3 py-0.5 text-[11px]">
                  {r.count == null ? '⋯' : `⋯ ${r.count} unchanged line${r.count === 1 ? '' : 's'}`}
                </td>
              </tr>
            ) : (
              <tr key={i} ref={i === firstChange ? first : undefined} className={ROW[r.kind]}>
                <td className="w-10 select-none px-2 text-right align-top text-muted-foreground/60">{r.oldNo ?? ''}</td>
                <td className="w-10 select-none border-r px-2 text-right align-top text-muted-foreground/60">
                  {r.newNo ?? ''}
                </td>
                <td
                  className={cn(
                    'w-4 select-none pl-1.5 align-top',
                    r.kind === 'add' && 'text-green-700 dark:text-green-500',
                    r.kind === 'del' && 'text-red-700 dark:text-red-400',
                  )}
                >
                  {MARK[r.kind]}
                </td>
                <td className="whitespace-pre pr-3">{r.text || ' '}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  )
}
