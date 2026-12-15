import type { Task } from '@/hooks/useTasks'

// Branch / PR data on tasks is written by the `stash` CLI (migration 0007).
// Counts are derived from it: free, and no GitHub token in the app. PRs opened
// outside an agent session only show up once a task is linked to them.

export type PrState = NonNullable<Task['pr_state']>

export const PR_STATE_CLASS: Record<PrState, string> = {
  open: 'bg-green-100 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-400',
  draft: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300',
  merged: 'bg-purple-100 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300',
  closed: 'bg-red-100 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-400',
}

export type PrStats = { total: number; open: number; draft: number; merged: number; closed: number }

/** PRs linked to the project's tasks, counted once each (several tasks can share one). */
export function prStats(tasks: Task[]): PrStats {
  const byUrl = new Map<string, PrState>()
  for (const t of tasks) if (t.pr_url) byUrl.set(t.pr_url, t.pr_state ?? 'open')
  const stats: PrStats = { total: byUrl.size, open: 0, draft: 0, merged: 0, closed: 0 }
  for (const s of byUrl.values()) stats[s] += 1
  return stats
}

export type BranchSummary = {
  name: string
  total: number
  open: number
  /** The branch's PR, if its tasks link one (latest wins). */
  pr: { url: string; number: number | null; state: PrState } | null
}

/** Branches that tasks are worked on, active ones (with unfinished tasks) first. */
export function branchSummaries(tasks: Task[]): BranchSummary[] {
  const map = new Map<string, BranchSummary>()
  for (const t of tasks) {
    if (!t.branch) continue
    const b = map.get(t.branch) ?? { name: t.branch, total: 0, open: 0, pr: null }
    b.total += 1
    if (t.status !== 'done') b.open += 1
    if (t.pr_url) b.pr = { url: t.pr_url, number: t.pr_number ?? null, state: t.pr_state ?? 'open' }
    map.set(t.branch, b)
  }
  return [...map.values()].sort((a, b) => b.open - a.open || a.name.localeCompare(b.name))
}

/** Open a GitHub link in the system browser (desktop app) or a new tab (browser preview). */
export async function openExternal(url: string) {
  try {
    const { open } = await import('@tauri-apps/plugin-shell')
    await open(url)
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}
