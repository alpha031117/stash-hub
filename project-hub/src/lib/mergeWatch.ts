// Phase 5: what to change on the board given each linked PR's state on GitHub.
// Pure (no IO) so it can be tested; useMergeWatcher does the fetching/writing.
// Same rules as `stash pr-done`: a task only moves to done when GitHub reports
// its PR merged; running it again changes nothing.

export type WatchedTask = {
  id: string
  project_id: string
  status: string
  description: string | null
  blockers: string | null
  pr_url: string | null
  pr_number: number | null
  pr_state: 'open' | 'draft' | 'merged' | 'closed' | null
}

/** One PR as returned by the Rust `gh_pr_states` command. */
export type PrStateResult = {
  url: string
  number: number
  state: string // "open" | "closed"
  merged: boolean
  mergedAt: string | null
  draft: boolean
  error: string | null
}

export type TaskUpdate = {
  taskId: string
  projectId: string
  kind: 'merged' | 'closed' | 'state'
  /** Needs a position at the bottom of the project's Done column. */
  moveToDone: boolean
  patch: Record<string, unknown>
}

export const closedBlocker = (n: number) => `PR #${n} was closed without merging`

export function planPrUpdates(tasks: WatchedTask[], states: PrStateResult[]): TaskUpdate[] {
  const byUrl = new Map(states.filter((s) => !s.error).map((s) => [s.url, s]))
  const updates: TaskUpdate[] = []

  for (const t of tasks) {
    const pr = t.pr_url ? byUrl.get(t.pr_url) : undefined
    if (!pr) continue
    const n = pr.number || t.pr_number || 0

    if (pr.merged) {
      if (t.status === 'done' && t.pr_state === 'merged') continue
      const mergedAt = pr.mergedAt ?? new Date().toISOString()
      const note = `PR #${n} merged ${mergedAt.slice(0, 10)}: ${pr.url}`
      const patch: Record<string, unknown> = { pr_state: 'merged', pr_merged_at: mergedAt }
      if (t.status !== 'done') Object.assign(patch, { status: 'done', completed_at: mergedAt })
      if (!(t.description ?? '').includes(`PR #${n} merged`)) {
        patch.description = t.description ? `${t.description.trimEnd()}\n\n${note}` : note
      }
      updates.push({ taskId: t.id, projectId: t.project_id, kind: 'merged', moveToDone: t.status !== 'done', patch })
    } else if (pr.state === 'closed') {
      // Closed without merging: keep the status, flag it (shows in stand-ups as an issue).
      if (t.pr_state === 'closed') continue
      const msg = closedBlocker(n)
      const blockers = t.blockers?.includes(msg) ? t.blockers : t.blockers ? `${t.blockers.trimEnd()}\n${msg}` : msg
      updates.push({ taskId: t.id, projectId: t.project_id, kind: 'closed', moveToDone: false, patch: { pr_state: 'closed', blockers } })
    } else {
      const want = pr.draft ? 'draft' : 'open'
      if ((t.pr_state ?? 'open') !== want || t.pr_state === null) {
        updates.push({ taskId: t.id, projectId: t.project_id, kind: 'state', moveToDone: false, patch: { pr_state: want } })
      }
    }
  }
  return updates
}
