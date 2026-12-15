import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'

// Shared Claude project memory, kept in <local_path>/.stashhub/ by the Rust
// side (src-tauri/src/project_memory.rs). Desktop-only: these commands need the
// Tauri shell, so in a plain browser everything here is disabled.

export const memoryAvailable = isTauri()

export type PmEntry = { title: string; body: string }

export type PmStatus = {
  path: string
  folderExists: boolean
  linked: boolean
  hooksInstalled: boolean
  objectives: string | null
  requirementFiles: string[]
  memoryPath: string
  /** Newest first, at most 50. */
  memory: PmEntry[]
  memoryEntryCount: number
  /** Approved plan: .stashhub/project.md */
  plan: string | null
  /** Unapproved draft: .stashhub/project.draft.md */
  planDraft: string | null
}

export type PmBrief = {
  projectId: string
  projectName: string
  objectives: string
  successCriteria: string
  /** Absolute paths just picked, or `.stashhub/requirements/…` from before. */
  requirementFiles: string[]
}

const statusKey = (path: string | null | undefined) => ['project-memory', path ?? null]

export function useProjectMemoryStatus(path: string | null | undefined) {
  return useQuery({
    queryKey: statusKey(path),
    enabled: memoryAvailable && !!path,
    queryFn: () => invoke<PmStatus>('pm_status', { path }),
    staleTime: 10_000,
    // Agents append to memory while StashHub is in the background.
    refetchOnWindowFocus: true,
  })
}

/** Write the brief into the folder and install the Claude Code hooks. */
export function useSetupProjectMemory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ path, brief }: { path: string; brief: PmBrief }) =>
      invoke<PmStatus>('pm_setup', { path, brief }),
    onSuccess: (status, { path }) => qc.setQueryData(statusKey(path), status),
  })
}

/** Claude Code drafts (or, with feedback, revises) the phased plan from the brief + requirement files. */
export function useDraftPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (args: { path: string; projectName: string; current?: string; feedback?: string }) =>
      invoke<string>('pm_draft_plan', args),
    onSuccess: (_plan, { path }) => qc.invalidateQueries({ queryKey: statusKey(path) }),
  })
}

export function useSavePlanDraft() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ path, text }: { path: string; text: string }) => invoke<void>('pm_save_plan_draft', { path, text }),
    onSuccess: (_r, { path }) => qc.invalidateQueries({ queryKey: statusKey(path) }),
  })
}

/** Approve: the text becomes .stashhub/project.md, which every Claude session then reads. */
export function useApprovePlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ path, text }: { path: string; text: string }) => invoke<PmStatus>('pm_approve_plan', { path, text }),
    onSuccess: (status, { path }) => qc.setQueryData(statusKey(path), status),
  })
}

export async function pickProjectFolder(): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title: 'Project folder' })
  return typeof picked === 'string' ? picked : null
}

export async function pickRequirementFiles(): Promise<string[]> {
  const picked = await open({ directory: false, multiple: true, title: 'Requirement files' })
  if (!picked) return []
  return Array.isArray(picked) ? picked : [picked]
}

/** Display name for a requirement path, absolute or `.stashhub/…`. */
export function fileLabel(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}
