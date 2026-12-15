import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/hooks/useAuth'
import { planPrUpdates, type PrStateResult, type WatchedTask } from '@/lib/mergeWatch'

// Phase 5: while StashHub is open, check the PRs linked to unfinished work and
// close tasks whose PR merged, with no Claude session needed. Runs at launch
// (catching up on merges while the app was closed), every few minutes, and
// when the window regains focus. The GitHub token stays in Rust (OS keyring).

const INTERVAL_MS = 5 * 60 * 1000
const FOCUS_MIN_GAP_MS = 60 * 1000

export type GhTokenStatus = { set: boolean; login: string | null }

type WatchState = {
  running: boolean
  lastCheckedAt: number | null
  lastResult: { merged: number; closed: number; checkedPrs: number } | null
  error: string | null
}

export const useMergeWatchStore = create<WatchState>(() => ({
  running: false,
  lastCheckedAt: null,
  lastResult: null,
  error: null,
}))

const TOKEN_KEY = ['gh-token']

export function useGhTokenStatus() {
  return useQuery({
    queryKey: TOKEN_KEY,
    enabled: isTauri(),
    queryFn: () => invoke<GhTokenStatus>('gh_token_status'),
    staleTime: 60_000,
  })
}

export function useSaveGhToken() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (token: string) => invoke<string>('gh_token_set', { token }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TOKEN_KEY })
      void checkMergedPrs(qc)
    },
  })
}

/**
 * Reuse the token Claude Code already has for GitHub MCP (Settings step 3), so
 * one paste covers both. The token is copied Rust-side; the webview never sees it.
 */
export function useGhTokenFromClaude() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => invoke<string>('gh_token_from_claude'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TOKEN_KEY })
      void checkMergedPrs(qc)
    },
  })
}

export function useClearGhToken() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => invoke<void>('gh_token_clear'),
    onSuccess: () => qc.invalidateQueries({ queryKey: TOKEN_KEY }),
  })
}

/** One pass: read linked PRs' states from GitHub and update the board. */
export async function checkMergedPrs(qc: QueryClient) {
  const store = useMergeWatchStore
  if (store.getState().running) return
  store.setState({ running: true, error: null })
  try {
    // Tasks still waiting on their PR, across every project the user can see (RLS).
    const { data, error } = await supabase
      .from('tasks')
      .select('id,project_id,status,description,blockers,pr_url,pr_number,pr_state')
      .not('pr_url', 'is', null)
      .or('pr_state.is.null,pr_state.in.(open,draft)')
    if (error) throw error
    const tasks = (data ?? []) as WatchedTask[]
    const urls = [...new Set(tasks.map((t) => t.pr_url!))]
    if (!urls.length) {
      store.setState({ lastCheckedAt: Date.now(), lastResult: { merged: 0, closed: 0, checkedPrs: 0 } })
      return
    }

    const states = await invoke<PrStateResult[]>('gh_pr_states', { urls })
    const updates = planPrUpdates(tasks, states)

    // Bottom of each project's Done column, as the board and the CLI do.
    const donePos = new Map<string, number>()
    for (const u of updates) {
      const patch = { ...u.patch }
      if (u.moveToDone) {
        if (!donePos.has(u.projectId)) {
          const { data: top } = await supabase
            .from('tasks')
            .select('position')
            .eq('project_id', u.projectId)
            .eq('status', 'done')
            .order('position', { ascending: false })
            .limit(1)
          donePos.set(u.projectId, Number(top?.[0]?.position ?? 0))
        }
        const next = donePos.get(u.projectId)! + 1000
        donePos.set(u.projectId, next)
        patch.position = next
      }
      const { error: upErr } = await supabase.from('tasks').update(patch).eq('id', u.taskId)
      if (upErr) throw upErr
    }

    if (updates.length) {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      qc.invalidateQueries({ queryKey: ['dashboard-tasks'] })
    }
    const failed = states.filter((s) => s.error)
    store.setState({
      lastCheckedAt: Date.now(),
      lastResult: {
        merged: updates.filter((u) => u.kind === 'merged').length,
        closed: updates.filter((u) => u.kind === 'closed').length,
        checkedPrs: urls.length,
      },
      error: failed.length ? `Couldn't read ${failed.length} PR(s): ${failed[0].error}` : null,
    })
  } catch (e) {
    store.setState({ lastCheckedAt: Date.now(), error: e instanceof Error ? e.message : String(e) })
  } finally {
    store.setState({ running: false })
  }
}

/** Mount once (AppLayout): runs the check on launch, on a timer and on focus. */
export function useMergeWatcher() {
  const qc = useQueryClient()
  const signedIn = useAuth((s) => !!s.session)
  const { data: token } = useGhTokenStatus()
  const active = isTauri() && signedIn && !!token?.set

  // No token of its own yet: take the one Claude Code has (once per launch;
  // silently does nothing if GitHub MCP isn't connected).
  const fromClaude = useGhTokenFromClaude()
  const triedImport = useRef(false)
  useEffect(() => {
    if (!isTauri() || !signedIn || !token || token.set || triedImport.current) return
    triedImport.current = true
    fromClaude.mutate(undefined, { onError: () => {} })
  }, [signedIn, token, fromClaude])

  useEffect(() => {
    if (!active) return
    void checkMergedPrs(qc)
    const timer = window.setInterval(() => void checkMergedPrs(qc), INTERVAL_MS)
    const onFocus = () => {
      const last = useMergeWatchStore.getState().lastCheckedAt ?? 0
      if (Date.now() - last > FOCUS_MIN_GAP_MS) void checkMergedPrs(qc)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [active, qc])
}
