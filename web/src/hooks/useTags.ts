'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, unwrap } from '@/lib/api'
import { createTag, deleteTag, setTaskTags } from '@/server/actions/data'
import { useUiStore } from '@/stores/uiStore'
import type { Tag } from '@/lib/types'

export type { Tag } from '@/lib/types'

const QUERY_KEY = (companyId: string | null) => ['tags', companyId]

export function useTags() {
  const companyId = useUiStore((s) => s.activeCompanyId)

  return useQuery({
    queryKey: QUERY_KEY(companyId),
    enabled: !!companyId,
    queryFn: () => apiGet<Tag[]>('/api/tags', { companyId }),
  })
}

export function useCreateTag() {
  const qc = useQueryClient()
  const companyId = useUiStore((s) => s.activeCompanyId)

  return useMutation({
    mutationFn: (values: { name: string; color?: string }) =>
      unwrap(createTag(companyId!, values)),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY(companyId) }),
  })
}

export function useDeleteTag() {
  const qc = useQueryClient()
  const companyId = useUiStore((s) => s.activeCompanyId)

  return useMutation({
    mutationFn: (id: string) => unwrap(deleteTag(id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY(companyId) }),
  })
}

// Task-tag junction
export function useTaskTags(taskId: string | null) {
  return useQuery({
    queryKey: ['task_tags', taskId],
    enabled: !!taskId,
    queryFn: () => apiGet<string[]>('/api/task-tags', { taskId }),
  })
}

export function useSetTaskTags(taskId: string | null) {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async (tagIds: string[]) => {
      if (!taskId) return
      await unwrap(setTaskTags(taskId, tagIds))
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['task_tags', taskId] }),
  })
}
