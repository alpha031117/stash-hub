import { useMemo } from 'react'
import { GitPullRequest } from 'lucide-react'
import { useTasks } from '@/hooks/useTasks'
import { prStats } from '@/lib/github'

/**
 * Project page strip: how many PRs this project's tasks are linked to, by
 * state. Hidden until a task has a PR (stash CLI, Phase 3). Branches are shown
 * on task cards and filtered from the board's filter bar.
 */
export function ProjectGithubSummary({ projectId }: { projectId: string }) {
  const { data: tasks = [] } = useTasks(projectId)
  const stats = useMemo(() => prStats(tasks), [tasks])

  if (!stats.total) return null

  const counts = [
    { label: 'open', n: stats.open + stats.draft, cls: 'text-green-700 dark:text-green-400' },
    { label: 'merged', n: stats.merged, cls: 'text-purple-700 dark:text-purple-300' },
    { label: 'closed', n: stats.closed, cls: 'text-red-700 dark:text-red-400' },
  ].filter((c) => c.n > 0)

  return (
    <div className="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm">
      <GitPullRequest className="size-4 text-muted-foreground" />
      <span className="font-medium">
        {stats.total} PR{stats.total === 1 ? '' : 's'}
      </span>
      {counts.length > 0 && (
        <span className="text-muted-foreground">
          (
          {counts.map((c, i) => (
            <span key={c.label}>
              {i > 0 && ' · '}
              <span className={c.cls}>
                {c.n} {c.label}
              </span>
            </span>
          ))}
          )
        </span>
      )}
    </div>
  )
}
