import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  FileDiff,
  List,
  Loader2,
  MoreHorizontal,
} from 'lucide-react'
import { useSessions, type ClaudeSession } from '@/lib/claudeSessions'
import { usePanel } from '@/lib/claudePanel'
import { chatEdits, relativeTo } from '@/lib/fileDiff'
import {
  fileDir,
  fileFromEdit,
  fileName,
  gapLines,
  hunkRows,
  pairRanges,
  parseDiff,
  type DiffFile,
  type GapRow,
  type LineRow,
  type Row,
} from '@/lib/gitDiff'
import { langOf, tokenizeLines, type Token, type TokenKind } from '@/lib/syntax'
import { projectArg, type PmProject } from '@/hooks/useProjectMemory'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

// The right panel's Changes tab (the user's reference): a scope menu (this
// chat's edits, all changes vs the base branch, uncommitted changes, another
// branch, one commit), a file list with +/− counts, and every file's diff with
// both line numbers, folded "N unmodified lines" that name the enclosing
// function or class, changed words marked and code coloured.

type Scope =
  | { kind: 'chat' }
  | { kind: 'uncommitted' }
  | { kind: 'base'; rev: string }
  | { kind: 'commit'; rev: string; label: string }
type GitInfo = {
  branch: string | null
  base: string | null
  branches: string[]
  commits: { sha: string; short: string; subject: string; date: string }[]
}
type GitDiffResult = { diff: string; truncated: boolean; newRev: string | null; oldRev: string | null }

const MAX_ROWS = 3000

export function ChangesPanel({ session }: { session: ClaudeSession | null }) {
  const items = useSessions((s) => (session ? s.chats[session.id]?.items : undefined))
  const change = usePanel((p) => p.change)
  const edits = useMemo(() => chatEdits(items ?? []), [items])
  const project = session?.project ?? null
  const [scope, setScope] = useState<Scope>(() => (edits.length ? { kind: 'chat' } : { kind: 'uncommitted' }))
  const [showList, setShowList] = useState(true)
  const [viewed, setViewed] = useState<Set<string>>(new Set())
  const scroller = useRef<HTMLDivElement>(null)
  const sections = useRef(new Map<string, HTMLElement>())

  const root = useQuery({
    queryKey: ['ws-root', project?.id, project?.local_path],
    enabled: !!project,
    queryFn: () => invoke<string>('ws_root', { project: projectArg(project!) }),
  })
  const info = useQuery({
    queryKey: ['gv-info', project?.id, project?.local_path],
    enabled: !!project,
    queryFn: () => invoke<GitInfo | null>('gv_info', { project: projectArg(project!) }),
    staleTime: 10_000,
  })
  const diff = useQuery({
    queryKey: ['gv-diff', project?.id, project?.local_path, scope],
    enabled: !!project && scope.kind !== 'chat',
    queryFn: () =>
      invoke<GitDiffResult | null>('gv_diff', {
        project: projectArg(project!),
        scope: scope.kind,
        rev: scope.kind === 'base' || scope.kind === 'commit' ? scope.rev : null,
      }),
    staleTime: 5_000,
    refetchOnWindowFocus: true,
  })

  // Claude just edited a file: show this chat's edits, at that file.
  const [lastChange, setLastChange] = useState(change)
  if (change !== lastChange) {
    setLastChange(change)
    if (change && change.sessionId === session?.id && scope.kind !== 'chat') setScope({ kind: 'chat' })
  }

  const files: DiffFile[] = useMemo(() => {
    if (scope.kind === 'chat') {
      const seen = new Map<string, number>()
      return edits.map((e) => {
        const f = fileFromEdit(e, `e-${e.key}`)
        const n = (seen.get(f.path) ?? 0) + 1
        seen.set(f.path, n)
        const rel = root.data ? relativeTo(root.data, f.path) : null
        return { ...f, path: rel ?? f.path, oldPath: n > 1 ? `edit ${n}` : null }
      })
    }
    return diff.data ? parseDiff(diff.data.diff) : []
  }, [scope.kind, edits, diff.data, root.data])

  useEffect(() => {
    if (scope.kind !== 'chat' || !change || change.sessionId !== session?.id) return
    const el = sections.current.get(`e-${change.key}`)
    if (el && scroller.current) scroller.current.scrollTop = el.offsetTop
  }, [change, scope.kind, session?.id, files])

  if (!session) return <Empty text="Open a chat to see what changed." />

  const git = info.data
  const base = git?.base ?? null
  const label =
    scope.kind === 'chat'
      ? `This chat · ${edits.length} edit${edits.length === 1 ? '' : 's'}`
      : scope.kind === 'uncommitted'
        ? 'Uncommitted changes'
        : scope.kind === 'base'
          ? `All changes vs ${scope.rev}`
          : scope.label
  const jump = (id: string) => {
    const el = sections.current.get(id)
    if (el && scroller.current) scroller.current.scrollTop = el.offsetTop
  }
  const toggleViewed = (key: string) =>
    setViewed((v) => {
      const next = new Set(v)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const added = files.reduce((n, f) => n + f.added, 0)
  const removed = files.reduce((n, f) => n + f.removed, 0)
  const loading = scope.kind !== 'chat' && diff.isLoading

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b px-2 py-2">
        <DropdownMenu>
          <DropdownMenuTrigger
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md bg-muted/60 px-3 py-1.5 text-left text-sm outline-none hover:bg-muted data-[popup-open]:bg-muted"
            title={label}
          >
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            {edits.length > 0 && (
              <ScopeItem
                label="This chat"
                hint={`${edits.length} edit${edits.length === 1 ? '' : 's'}`}
                onClick={() => setScope({ kind: 'chat' })}
              />
            )}
            {git && base && (
              <ScopeItem
                label="All changes"
                hint={`vs ${base}`}
                onClick={() => setScope({ kind: 'base', rev: base })}
              />
            )}
            {git && <ScopeItem label="Uncommitted changes" onClick={() => setScope({ kind: 'uncommitted' })} />}
            {git && git.branches.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="py-2">
                    <span className="flex-1">Compare against</span>
                    <span className="text-muted-foreground">{scope.kind === 'base' ? scope.rev : base}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-80 w-64 overflow-y-auto">
                    {git.branches
                      .filter((b) => b !== git.branch)
                      .map((b) => (
                        <DropdownMenuItem key={b} onClick={() => setScope({ kind: 'base', rev: b })}>
                          <span className="truncate">{b}</span>
                        </DropdownMenuItem>
                      ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </>
            )}
            {git && git.commits.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="py-2">
                    <span className="flex-1">Commits</span>
                    <span className="font-mono text-muted-foreground">
                      {scope.kind === 'commit' ? scope.label.split(' ')[0] : git.commits[0].short}
                    </span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-96 w-96 overflow-y-auto">
                    {git.commits.map((c) => (
                      <DropdownMenuItem
                        key={c.sha}
                        onClick={() => setScope({ kind: 'commit', rev: c.sha, label: `${c.short} ${c.subject}` })}
                        title={`${c.subject}\n${c.date}`}
                      >
                        <span className="shrink-0 font-mono text-muted-foreground">{c.short}</span>
                        <span className="truncate">{c.subject}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </>
            )}
            {!git && !info.isLoading && edits.length === 0 && (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">This project folder isn't a git repository.</p>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <IconButton
          title={showList ? 'Hide the file list' : 'Show the file list'}
          onClick={() => setShowList(!showList)}
          on={showList}
        >
          <List className="size-4" />
        </IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger className="rounded-md p-1.5 text-muted-foreground outline-none hover:bg-muted hover:text-foreground">
            <MoreHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onClick={() => void diff.refetch()} disabled={scope.kind === 'chat'}>
              Refresh
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setViewed(new Set(files.map((f) => viewKey(scope, f))))}>
              Mark all as viewed
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setViewed(new Set())}>Mark all as not viewed</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {loading ? (
        <Empty text="Reading the changes…" busy />
      ) : diff.error && scope.kind !== 'chat' ? (
        <Empty text={String(diff.error)} />
      ) : scope.kind !== 'chat' && diff.data === null ? (
        <Empty text="This project folder isn't a git repository." />
      ) : files.length === 0 ? (
        <Empty
          text={
            scope.kind === 'chat'
              ? "Claude hasn't changed any files in this chat yet."
              : scope.kind === 'uncommitted'
                ? 'No uncommitted changes.'
                : 'No changes.'
          }
        />
      ) : (
        <>
          {showList && (
            <div className="max-h-[38%] shrink-0 overflow-y-auto border-b py-1">
              {files.map((f) => (
                <FileRow
                  key={f.id}
                  file={f}
                  project={project}
                  viewed={viewed.has(viewKey(scope, f))}
                  onViewed={() => toggleViewed(viewKey(scope, f))}
                  onJump={() => jump(f.id)}
                />
              ))}
              <div className="px-3 pt-1 text-[11px] text-muted-foreground">
                {files.length} file{files.length === 1 ? '' : 's'} ·{' '}
                <span className="text-green-600 dark:text-green-400">+{added}</span>{' '}
                <span className="text-red-600 dark:text-red-400">−{removed}</span>
                {diff.data?.truncated && scope.kind !== 'chat' && ' · cut short (very large diff)'}
              </div>
            </div>
          )}
          <div ref={scroller} className="relative flex-1 min-h-0 overflow-auto">
            {files.map((f) => (
              <FileSection
                key={`${f.id}-${scope.kind}`}
                file={f}
                project={project}
                newRev={scope.kind === 'commit' ? (diff.data?.newRev ?? null) : null}
                viewed={viewed.has(viewKey(scope, f))}
                onViewed={() => toggleViewed(viewKey(scope, f))}
                sectionRef={(el) => {
                  if (el) sections.current.set(f.id, el)
                  else sections.current.delete(f.id)
                }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

const viewKey = (scope: Scope, f: DiffFile) =>
  `${scope.kind}:${scope.kind === 'base' || scope.kind === 'commit' ? scope.rev : ''}:${f.path}:${f.oldPath ?? ''}`

function Empty({ text, busy }: { text: string; busy?: boolean }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
      {busy ? <Loader2 className="size-5 animate-spin" /> : <FileDiff className="size-6" />}
      {text}
    </div>
  )
}

function ScopeItem({ label, hint, onClick }: { label: string; hint?: string; onClick: () => void }) {
  return (
    <DropdownMenuItem onClick={onClick} className="py-2">
      <span className="flex-1">{label}</span>
      {hint && <span className="text-muted-foreground">{hint}</span>}
    </DropdownMenuItem>
  )
}

function IconButton({
  title,
  onClick,
  on,
  children,
}: {
  title: string
  onClick: () => void
  on?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        'rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground',
        on && 'text-foreground',
      )}
    >
      {children}
    </button>
  )
}

function Stats({ file }: { file: DiffFile }) {
  if (file.binary) return <span className="text-muted-foreground">binary</span>
  return (
    <span className="shrink-0 font-mono tabular-nums">
      {file.status === 'added' && <span className="text-green-600 dark:text-green-400">A </span>}
      {file.status === 'deleted' && <span className="text-red-600 dark:text-red-400">D </span>}
      {file.status === 'renamed' && <span className="text-amber-600 dark:text-amber-400">R </span>}
      {file.added > 0 && <span className="text-green-600 dark:text-green-400">+{file.added}</span>}
      {file.added > 0 && file.removed > 0 && ' '}
      {file.removed > 0 && <span className="text-red-600 dark:text-red-400">−{file.removed}</span>}
    </span>
  )
}

function ViewedButton({ viewed, onClick }: { viewed: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title={viewed ? 'Viewed (click to unmark)' : 'Mark as viewed'}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
    >
      {viewed ? <CheckCircle2 className="size-4 text-green-600 dark:text-green-400" /> : <Circle className="size-4" />}
    </button>
  )
}

const openFile = (project: PmProject | null, path: string) => {
  if (project) void invoke('ws_open', { project: projectArg(project), rel: path }).catch(() => {})
}

function FileRow({
  file,
  project,
  viewed,
  onViewed,
  onJump,
}: {
  file: DiffFile
  project: PmProject | null
  viewed: boolean
  onViewed: () => void
  onJump: () => void
}) {
  const dir = fileDir(file.path)
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onJump}
      onKeyDown={(e) => e.key === 'Enter' && onJump()}
      className={cn(
        'group flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-[13px] hover:bg-muted/60',
        viewed && 'opacity-60',
      )}
      title={file.oldPath && file.status === 'renamed' ? `${file.oldPath} → ${file.path}` : file.path}
    >
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">{fileName(file.path)}</span>
        {dir && <span className="ml-1.5 text-muted-foreground">{dir}</span>}
        {file.oldPath && file.status !== 'renamed' && (
          <span className="ml-1.5 text-muted-foreground">· {file.oldPath}</span>
        )}
      </span>
      <Stats file={file} />
      <ViewedButton viewed={viewed} onClick={onViewed} />
      <button
        type="button"
        title="Open the file"
        disabled={file.status === 'deleted' || !project}
        onClick={(e) => {
          e.stopPropagation()
          openFile(project, file.path)
        }}
        className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-30"
      >
        <ArrowUpRight className="size-4" />
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 rounded text-muted-foreground outline-none hover:text-foreground"
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onClick={() => void navigator.clipboard.writeText(file.path)}>Copy path</DropdownMenuItem>
          <DropdownMenuItem disabled={file.status === 'deleted'} onClick={() => openFile(project, file.path)}>
            Open the file
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onViewed}>{viewed ? 'Mark as not viewed' : 'Mark as viewed'}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const TOKEN: Record<TokenKind, string> = {
  plain: '',
  kw: 'text-violet-700 dark:text-violet-300',
  str: 'text-green-700 dark:text-lime-300',
  com: 'text-muted-foreground italic',
  num: 'text-orange-600 dark:text-orange-300',
  fn: 'text-blue-700 dark:text-sky-300',
  type: 'text-teal-700 dark:text-teal-300',
  var: 'text-sky-700 dark:text-sky-200',
  tag: 'text-rose-700 dark:text-rose-300',
}

/** Tokens with the changed range marked: tokens are split at the range's edges. */
function Code({ tokens, mark, kind }: { tokens: Token[]; mark?: [number, number]; kind: LineRow['kind'] }) {
  const out: React.ReactNode[] = []
  let pos = 0
  tokens.forEach((t, i) => {
    const cuts = [0, t.text.length]
    if (mark) for (const m of mark) if (m > pos && m < pos + t.text.length) cuts.push(m - pos)
    cuts.sort((a, b) => a - b)
    for (let c = 0; c < cuts.length - 1; c++) {
      const text = t.text.slice(cuts[c], cuts[c + 1])
      if (!text) continue
      const at = pos + cuts[c]
      const marked = !!mark && at >= mark[0] && at < mark[1]
      out.push(
        <span
          key={`${i}-${c}`}
          className={cn(
            TOKEN[t.kind],
            marked && (kind === 'del' ? 'rounded-sm bg-red-500/35' : 'rounded-sm bg-green-500/35'),
          )}
        >
          {text}
        </span>,
      )
    }
    pos += t.text.length
  })
  return <>{out.length ? out : ' '}</>
}

function FileSection({
  file,
  project,
  newRev,
  viewed,
  onViewed,
  sectionRef,
}: {
  file: DiffFile
  project: PmProject | null
  newRev: string | null
  viewed: boolean
  onViewed: () => void
  sectionRef: (el: HTMLElement | null) => void
}) {
  const qc = useQueryClient()
  const [opened, setOpened] = useState<Record<string, LineRow[]>>({})
  const [loadingGap, setLoadingGap] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The rows with opened gaps replaced by their lines.
  const rows: Row[] = useMemo(() => {
    const base = hunkRows(file)
    return base.flatMap((r) => (r.kind === 'gap' && opened[r.id] ? opened[r.id] : [r]))
  }, [file, opened])
  const shown = showAll ? rows : rows.slice(0, MAX_ROWS)
  const marks = useMemo(() => pairRanges(shown), [shown])
  const tokens = useMemo(
    () =>
      tokenizeLines(
        shown.map((r) => (r.kind === 'gap' ? '' : r.text)),
        langOf(file.path),
      ),
    [shown, file.path],
  )

  const openGap = async (gap: GapRow) => {
    if (gap.lines) {
      setOpened((o) => ({ ...o, [gap.id]: gap.lines! }))
      return
    }
    if (!project) return
    setLoadingGap(gap.id)
    setError(null)
    try {
      const text = await qc.fetchQuery({
        queryKey: ['gv-file', project.id, project.local_path, newRev, file.path],
        queryFn: () => invoke<string | null>('gv_file', { project: projectArg(project), rev: newRev, path: file.path }),
        staleTime: 10_000,
      })
      if (text == null) setError('The file could not be read.')
      else setOpened((o) => ({ ...o, [gap.id]: gapLines(gap, text) }))
    } catch (e) {
      setError(String(e))
    } finally {
      setLoadingGap(null)
    }
  }

  const dir = fileDir(file.path)
  return (
    <section ref={sectionRef} className="border-b">
      <div
        role="button"
        tabIndex={0}
        onClick={onViewed}
        onKeyDown={(e) => e.key === 'Enter' && onViewed()}
        className="sticky top-0 z-10 flex cursor-pointer items-center gap-2 border-b bg-background/95 px-3 py-1.5 text-[13px] backdrop-blur"
        title={viewed ? 'Show the diff again' : 'Mark as viewed and fold'}
      >
        {viewed ? <ChevronRight className="size-4 shrink-0" /> : <ChevronDown className="size-4 shrink-0" />}
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">{fileName(file.path)}</span>
          {dir && <span className="ml-1.5 text-muted-foreground">{dir}</span>}
        </span>
        <Stats file={file} />
        <ViewedButton viewed={viewed} onClick={onViewed} />
      </div>
      {!viewed &&
        (file.binary ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">Binary file: not shown.</p>
        ) : (
          <div className="py-1 font-mono text-[12.5px] leading-[1.6]">
            {shown.map((r, i) =>
              r.kind === 'gap' ? (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => void openGap(r)}
                  disabled={loadingGap === r.id}
                  className="flex w-full items-center gap-4 px-4 py-2 text-left text-muted-foreground hover:bg-muted/50"
                  title="Show these lines"
                >
                  <span className="shrink-0 font-sans text-[12px]">
                    {loadingGap === r.id ? (
                      <Loader2 className="inline size-3.5 animate-spin" />
                    ) : r.count == null ? (
                      'Show the rest of the file'
                    ) : (
                      `${r.count} unmodified line${r.count === 1 ? '' : 's'}`
                    )}
                  </span>
                  {r.context && <span className="truncate">{r.context}</span>}
                </button>
              ) : (
                <Fragment key={i}>
                  <div
                    className={cn(
                      'relative flex',
                      r.kind === 'add' && 'bg-green-500/12 dark:bg-green-500/15',
                      r.kind === 'del' && 'bg-red-500/12 dark:bg-red-500/15',
                    )}
                  >
                    <span
                      className={cn(
                        'w-[3px] shrink-0',
                        r.kind === 'add' && 'bg-green-500',
                        r.kind === 'del' &&
                          'bg-[repeating-linear-gradient(135deg,rgb(239_68_68)_0_2px,transparent_2px_5px)]',
                      )}
                    />
                    <span className="w-11 shrink-0 select-none pr-2 text-right text-muted-foreground/70">
                      {r.oldNo ?? ''}
                    </span>
                    <span className="w-11 shrink-0 select-none pr-2 text-right text-muted-foreground/70">
                      {r.newNo ?? ''}
                    </span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words pl-3 pr-3">
                      <Code tokens={tokens[i]} mark={marks.get(i)} kind={r.kind} />
                    </span>
                  </div>
                </Fragment>
              ),
            )}
            {rows.length > shown.length && (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="w-full px-4 py-2 text-left font-sans text-xs text-muted-foreground hover:bg-muted/50"
              >
                Show all {rows.length} lines
              </button>
            )}
            {error && <p className="px-4 py-1 font-sans text-xs text-destructive">{error}</p>}
          </div>
        ))}
    </section>
  )
}
