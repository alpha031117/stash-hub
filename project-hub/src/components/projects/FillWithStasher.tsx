import { ChevronDown, FileText, FolderCode, Loader2, Sparkles } from 'lucide-react'
import { useDraftBrief, type BriefDraft, type BriefSource } from '@/hooks/useProjectMemory'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

type Props = {
  /** Read when clicked, so the latest form values go to Claude. */
  current: () => { name: string; codePath: string; objectives: string; successCriteria: string }
  projectId: string | null
  files: string[]
  hasCode: boolean
  onFill: (d: BriefDraft) => void
  onBusy?: (busy: boolean) => void
}

/**
 * "Fill up with Stasher" (the user's name for it): asks Claude Code to fill the
 * brief's objectives and success criteria from the attached requirement files,
 * or from the code folder's README, other Markdown and manifests. What's
 * already typed is passed along to keep and complete. Nothing is saved until
 * the form is.
 */
export function FillWithStasher({ current, projectId, files, hasCode, onFill, onBusy }: Props) {
  const draft = useDraftBrief()

  const run = (source: BriefSource) => {
    const c = current()
    onBusy?.(true)
    draft.mutate(
      {
        name: c.name,
        projectId,
        codePath: c.codePath.trim() || null,
        files,
        source,
        objectives: c.objectives,
        successCriteria: c.successCriteria,
      },
      { onSuccess: onFill, onSettled: () => onBusy?.(false) },
    )
  }

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={draft.isPending}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium outline-none transition-colors',
            'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-primary/40',
            'disabled:cursor-default disabled:hover:bg-primary/10',
          )}
        >
          {draft.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
          {draft.isPending ? 'Stasher is reading…' : 'Fill up with Stasher'}
          {!draft.isPending && <ChevronDown className="size-3.5 opacity-70" />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuItem disabled={files.length === 0} onClick={() => run('files')}>
            <FileText className="size-4" />
            <div>
              <div>From the attached files</div>
              <div className="text-xs text-muted-foreground">
                {files.length
                  ? `Reads ${files.length} requirement file${files.length === 1 ? '' : 's'}`
                  : 'Attach requirement files first'}
              </div>
            </div>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!hasCode} onClick={() => run('code')}>
            <FolderCode className="size-4" />
            <div>
              <div>From the codebase</div>
              <div className="text-xs text-muted-foreground">
                {hasCode ? 'Reads the README, other .md files and manifests' : 'Pick the code folder first'}
              </div>
            </div>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {draft.isError && <p className="max-w-64 text-right text-xs text-destructive">{String(draft.error)}</p>}
    </div>
  )
}
