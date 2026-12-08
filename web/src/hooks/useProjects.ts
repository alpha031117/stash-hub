'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, unwrap } from '@/lib/api'
import { createProject, deleteProject, updateProject } from '@/server/actions/data'
import { useUiStore } from '@/stores/uiStore'
import type { Project, ProjectInput, ProjectRow } from '@/lib/types'

export type { Project } from '@/lib/types'

function projectQueryKey(companyId: string | null) {
  return ['projects', companyId]
}

export function useProjects() {
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)

  return useQuery({
    queryKey: projectQueryKey(activeCompanyId),
    enabled: !!activeCompanyId,
    queryFn: () => apiGet<Project[]>('/api/projects', { companyId: activeCompanyId }),
  })
}

/** id, name, company_id of every project — shared by dashboard, standup, notes. */
export function useAllProjectRows() {
  return useQuery({
    queryKey: ['all-projects'],
    queryFn: () => apiGet<ProjectRow[]>('/api/projects/all'),
  })
}

export function useCreateProject() {
  const qc = useQueryClient()
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)

  return useMutation({
    mutationFn: (values: ProjectInput) => unwrap(createProject(activeCompanyId!, values)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: projectQueryKey(activeCompanyId) })
      qc.invalidateQueries({ queryKey: ['all-projects'] })
    },
  })
}

export function useUpdateProject() {
  const qc = useQueryClient()
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)

  return useMutation({
    mutationFn: ({ id, ...values }: ProjectInput & { id: string }) =>
      unwrap(updateProject(id, values)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: projectQueryKey(activeCompanyId) })
      qc.invalidateQueries({ queryKey: ['all-projects'] })
    },
  })
}

export function useDeleteProject() {
  const qc = useQueryClient()
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)

  return useMutation({
    mutationFn: (id: string) => unwrap(deleteProject(id)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: projectQueryKey(activeCompanyId) })
      qc.invalidateQueries({ queryKey: ['all-projects'] })
    },
  })
}
