import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'

// Each project's knowledge (brief, plan, progress, memory, requirement files)
// lives in its Stash folder (default ~/Stash/<project>/), created as soon as the
// project exists; a code folder (`local_path`) is optional and only gets a link
// plus the Claude Code hooks. Rust side: src-tauri/src/project_memory.rs.
// Desktop-only: in a plain browser everything here is disabled.

export const memoryAvailable = isTauri()

export type PmEntry = { title: string; body: string }

export type PmStatus = {
  /** The project's folder in the Stash. */
  stashDir: string
  codePath: string | null
  codeFolderExists: boolean
  codeLinked: boolean
  hooksInstalled: boolean
  brief: string | null
  /** `requirements/<name>`, relative to stashDir. */
  requirementFiles: string[]
  memoryPath: string
  /** Newest first, at most 50. */
  memory: PmEntry[]
  memoryEntryCount: number
  /** Approved plan: plan.md */
  plan: string | null
  /** Unapproved draft: plan.draft.md */
  planDraft: string | null
  /** Claude's "Where things stand" in progress.md. */
  progressNow: string | null
  /** Files moved in from an older <code folder>/.stashhub/ on this call. */
  migrated: string[]
}

export type PmBrief = {
  objectives: string
  successCriteria: string
  /** Absolute paths just picked, or `requirements/…` (older: `.stashhub/requirements/…`) from before. */
  requirementFiles: string[]
}

/** What the Rust side needs to find or create the project's Stash folder. */
export type PmProject = { id: string; name: string; local_path?: string | null }

/** A project as the Rust commands take it. */
export const projectArg = (p: PmProject) => ({ id: p.id, name: p.name, codePath: p.local_path || null })

const statusKey = (p: PmProject | null | undefined) => ['project-memory', p?.id ?? null, p?.local_path ?? null]

export function useProjectMemoryStatus(project: PmProject | null | undefined) {
  return useQuery({
    queryKey: statusKey(project),
    enabled: memoryAvailable && !!project,
    // Also creates the Stash folder (and moves an old .stashhub/ in) the first time.
    queryFn: () => invoke<PmStatus>('pm_status', { project: projectArg(project!) }),
    staleTime: 10_000,
    // Agents append to memory while StashHub is in the background.
    refetchOnWindowFocus: true,
  })
}

/** Every memory.md entry, oldest first (for the memory graph). */
export function useProjectMemoryEntries(project: PmProject | null | undefined) {
  return useQuery({
    queryKey: ['project-memory-all', project?.id ?? null],
    enabled: memoryAvailable && !!project,
    queryFn: () => invoke<PmEntry[]>('pm_memory', { project: projectArg(project!) }),
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  })
}

/** Write the brief into the Stash folder; with a code folder, link it and install the Claude Code hooks. */
export function useSetupProjectMemory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ project, brief }: { project: PmProject; brief: PmBrief }) =>
      invoke<PmStatus>('pm_setup', { project: projectArg(project), brief }),
    onSuccess: (status, { project }) => qc.setQueryData(statusKey(project), status),
  })
}

/** Claude Code drafts (or, with feedback, revises) the phased plan from the brief + requirement files. */
export function useDraftPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ project, current, feedback }: { project: PmProject; current?: string; feedback?: string }) =>
      invoke<string>('pm_draft_plan', { project: projectArg(project), current, feedback }),
    onSuccess: (_plan, { project }) => qc.invalidateQueries({ queryKey: statusKey(project) }),
  })
}

export function useSavePlanDraft() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ project, text }: { project: PmProject; text: string }) =>
      invoke<void>('pm_save_plan_draft', { project: projectArg(project), text }),
    onSuccess: (_r, { project }) => qc.invalidateQueries({ queryKey: statusKey(project) }),
  })
}

/** Approve: the text becomes plan.md, which every Claude session then reads. */
export function useApprovePlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ project, text }: { project: PmProject; text: string }) =>
      invoke<PmStatus>('pm_approve_plan', { project: projectArg(project), text }),
    onSuccess: (status, { project }) => qc.setQueryData(statusKey(project), status),
  })
}

/** Rewrite the board section of progress.md. Resolves to true when the file changed. */
export function writeBoard(project: PmProject, board: string) {
  return invoke<boolean>('pm_write_board', { project: projectArg(project), board })
}

export function revealFolder(path: string) {
  return invoke<void>('pm_reveal', { path })
}

// ---------------------------------------------------------------- Stash folder setting

export type StashRootInfo = { path: string; isDefault: boolean; projectCount: number }

const ROOT_KEY = ['stash-root']

export function useStashRoot() {
  return useQuery({
    queryKey: ROOT_KEY,
    enabled: memoryAvailable,
    queryFn: () => invoke<StashRootInfo>('stash_root_info'),
  })
}

/** Use another Stash folder; the project folders are moved there. */
export function useSetStashRoot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (path: string) => invoke<StashRootInfo>('stash_root_set', { path }),
    onSuccess: (info) => {
      qc.setQueryData(ROOT_KEY, info)
      qc.invalidateQueries({ queryKey: ['project-memory'] })
    },
  })
}

export async function pickProjectFolder(title = 'Code folder'): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title })
  return typeof picked === 'string' ? picked : null
}

export async function pickRequirementFiles(): Promise<string[]> {
  const picked = await open({ directory: false, multiple: true, title: 'Requirement files' })
  if (!picked) return []
  return Array.isArray(picked) ? picked : [picked]
}

/** Display name for a requirement path, absolute or `requirements/…`. */
export function fileLabel(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}

export type BriefDraft = { objectives: string; successCriteria: string }
export type BriefSource = 'files' | 'code'

/**
 * "Fill up with Stasher": Claude Code (read-only) drafts the objectives and
 * success criteria from the attached requirement files or the code folder's
 * Markdown and manifests. Works before the project is saved.
 */
export function useDraftBrief() {
  return useMutation({
    mutationFn: (args: {
      name: string
      projectId: string | null
      codePath: string | null
      files: string[]
      source: BriefSource
      objectives: string
      successCriteria: string
    }) => invoke<BriefDraft>('pm_draft_brief', args),
  })
}
