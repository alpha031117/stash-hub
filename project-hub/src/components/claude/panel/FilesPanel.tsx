import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ChevronRight, ExternalLink, File, Folder, FolderOpen, Loader2 } from 'lucide-react'
import { projectArg, type PmProject } from '@/hooks/useProjectMemory'
import { cn } from '@/lib/utils'

// Workspace files of the session's project (read only): a lazy tree, and a
// preview of the file picked. Files open in their default app from here.

type Entry = { name: string; path: string; dir: boolean; size: number }
type FileView = { size: number; text: string | null; binary: boolean; tooLarge: boolean }

const list = (project: PmProject, rel: string) => invoke<Entry[]>('ws_list', { project: projectArg(project), rel })
const openWith = (project: PmProject, rel: string) => invoke('ws_open', { project: projectArg(project), rel })

function size(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function FilesPanel({ project }: { project: PmProject | null }) {
  const [file, setFile] = useState<string | null>(null)
  const root = useQuery({
    queryKey: ['ws-root', project?.id, project?.local_path],
    enabled: !!project,
    queryFn: () => invoke<string>('ws_root', { project: projectArg(project!) }),
  })

  if (!project) {
    return <p className="p-6 text-sm text-muted-foreground">Open a session in a project to see its files.</p>
  }
  if (file) return <Preview project={project} rel={file} onBack={() => setFile(null)} />

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2 text-xs">
        <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{project.name}</div>
          <div className="truncate text-muted-foreground" title={root.data}>
            {root.data ?? '…'}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void openWith(project, '')}
          title="Open the folder"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ExternalLink className="size-3.5" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-auto py-1 text-sm">
        <Dir project={project} rel="" depth={0} onOpen={setFile} />
      </div>
    </div>
  )
}

function Dir({
  project,
  rel,
  depth,
  onOpen,
}: {
  project: PmProject
  rel: string
  depth: number
  onOpen: (rel: string) => void
}) {
  const q = useQuery({ queryKey: ['ws-list', project.id, rel], queryFn: () => list(project, rel), staleTime: 10_000 })
  if (q.isLoading)
    return (
      <Loader2 className="my-1 size-3.5 animate-spin text-muted-foreground" style={{ marginLeft: 12 + depth * 14 }} />
    )
  if (q.isError)
    return (
      <p className="px-3 py-1 text-xs text-destructive" style={{ paddingLeft: 12 + depth * 14 }}>
        {String(q.error)}
      </p>
    )
  if (!q.data?.length)
    return (
      <p className="py-1 text-xs text-muted-foreground" style={{ paddingLeft: 30 + depth * 14 }}>
        Empty
      </p>
    )
  return (
    <>
      {q.data.map((e) => (
        <Node key={e.path} entry={e} project={project} depth={depth} onOpen={onOpen} />
      ))}
    </>
  )
}

function Node({
  entry: e,
  project,
  depth,
  onOpen,
}: {
  entry: Entry
  project: PmProject
  depth: number
  onOpen: (rel: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => (e.dir ? setOpen(!open) : onOpen(e.path))}
        className="flex w-full items-center gap-1.5 py-[3px] pr-3 text-left hover:bg-muted/70"
        style={{ paddingLeft: 8 + depth * 14 }}
        title={e.path}
      >
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform',
            !e.dir && 'invisible',
            open && 'rotate-90',
          )}
        />
        {e.dir ? (
          <Folder className="size-4 shrink-0 text-sky-600 dark:text-sky-400" />
        ) : (
          <File className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate">{e.name}</span>
      </button>
      {e.dir && open && <Dir project={project} rel={e.path} depth={depth + 1} onOpen={onOpen} />}
    </>
  )
}

function Preview({ project, rel, onBack }: { project: PmProject; rel: string; onBack: () => void }) {
  const q = useQuery({
    queryKey: ['ws-read', project.id, rel],
    queryFn: () => invoke<FileView>('ws_read', { project: projectArg(project), rel }),
  })
  const lines = q.data?.text?.split('\n') ?? []
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-2 py-1.5 text-xs">
        <button
          type="button"
          onClick={onBack}
          title="Back to the files"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
        </button>
        <span className="min-w-0 flex-1 truncate font-mono" title={rel}>
          {rel}
        </span>
        {q.data && <span className="shrink-0 text-muted-foreground">{size(q.data.size)}</span>}
        <button
          type="button"
          onClick={() => void openWith(project, rel)}
          title="Open with its default app"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ExternalLink className="size-3.5" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-auto">
        {q.isLoading && <Loader2 className="m-4 size-4 animate-spin text-muted-foreground" />}
        {q.isError && <p className="p-4 text-sm text-destructive">{String(q.error)}</p>}
        {q.data?.binary && <p className="p-4 text-sm text-muted-foreground">A binary file: open it with its app.</p>}
        {q.data?.tooLarge && <p className="p-4 text-sm text-muted-foreground">Too large to preview (over 1 MB).</p>}
        {q.data?.text != null && (
          <table className="w-full border-collapse font-mono text-[12px] leading-[1.55]">
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td className="w-10 select-none border-r px-2 text-right align-top text-muted-foreground/60">
                    {i + 1}
                  </td>
                  <td className="whitespace-pre px-3">{l || ' '}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
