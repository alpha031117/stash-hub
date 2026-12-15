import { GitBranch, GitPullRequest, GitMerge } from 'lucide-react'
import type { Task } from '@/hooks/useTasks'
import { PR_STATE_CLASS, openExternal } from '@/lib/github'
import { cn } from '@/lib/utils'

/** The branch a task is worked on (display only). */
export function BranchChip({ branch, className }: { branch: string; className?: string }) {
  return (
    <span
      title={branch}
      className={cn(
        'inline-flex items-center gap-1 max-w-full rounded border px-1.5 py-0.5 text-xs font-mono text-muted-foreground bg-card',
        className,
      )}
    >
      <GitBranch className="size-3 shrink-0" />
      <span className="truncate">{branch}</span>
    </span>
  )
}

/** A task's PR: number + state, opens it on GitHub. */
export function PrChip({ task, className }: { task: Pick<Task, 'pr_url' | 'pr_number' | 'pr_state'>; className?: string }) {
  if (!task.pr_url) return null
  const state = task.pr_state ?? 'open'
  const Icon = state === 'merged' ? GitMerge : GitPullRequest
  return (
    <button
      type="button"
      title={`${state} · ${task.pr_url}`}
      // The card itself opens the task dialog and is draggable: keep this click to the link.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        openExternal(task.pr_url!)
      }}
      className={cn(
        'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium hover:underline',
        PR_STATE_CLASS[state],
        className,
      )}
    >
      <Icon className="size-3 shrink-0" />#{task.pr_number ?? '?'}
      <span className="font-normal">{state}</span>
    </button>
  )
}
