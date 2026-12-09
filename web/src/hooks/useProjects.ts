'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, apiSend } from '@/lib/api'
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
    mutationFn: (values: ProjectInput) => apiSend<Project>('POST', '/api/projects', { ...values, company_id: activeCompanyId }),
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
      apiSend<Project>('PATCH', `/api/projects/${id}`, values),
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
    mutationFn: (id: string) => apiSend('DELETE', `/api/projects/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: projectQueryKey(activeCompanyId) })
      qc.invalidateQueries({ queryKey: ['all-projects'] })
    },
  })
}
