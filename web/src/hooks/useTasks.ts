'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, apiSend } from '@/lib/api'
import type { Task, TaskInput, TaskStatus, TaskUpdate } from '@/lib/types'

export type { Task, TaskInput, TaskPriority, TaskStatus } from '@/lib/types'

function taskQueryKey(projectId: string) {
  return ['tasks', projectId]
}

const DASHBOARD_QUERY_KEY = ['dashboard-tasks']

export function useTasks(projectId: string) {
  return useQuery({
    queryKey: taskQueryKey(projectId),
    enabled: !!projectId,
    queryFn: () => apiGet<Task[]>('/api/tasks', { projectId }),
  })
}

/** Every task the user can see — shared by dashboard, standup and notes. */
export function useAllTasks(options?: { refetchOnMount?: 'always' }) {
  return useQuery({
    queryKey: DASHBOARD_QUERY_KEY,
    refetchOnMount: options?.refetchOnMount,
    queryFn: () => apiGet<Task[]>('/api/tasks/all'),
  })
}

export function useCreateTask(projectId: string) {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: (input: TaskInput) => apiSend<Task>('POST', '/api/tasks', { ...input, project_id: projectId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: taskQueryKey(projectId) })
      qc.invalidateQueries({ queryKey: DASHBOARD_QUERY_KEY })
    },
  })
}

export function useUpdateTask(projectId: string) {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: ({ id, ...values }: TaskUpdate) =>
      apiSend<Task>('PATCH', `/api/tasks/${id}`, values),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: taskQueryKey(projectId) })
      qc.invalidateQueries({ queryKey: DASHBOARD_QUERY_KEY })
    },
  })
}

export function useDeleteTask(projectId: string) {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/api/tasks/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: taskQueryKey(projectId) })
      qc.invalidateQueries({ queryKey: DASHBOARD_QUERY_KEY })
    },
  })
}

export function useMoveTask(sourceProjectId: string) {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: ({ taskId, targetProjectId }: { taskId: string; targetProjectId: string }) =>
      apiSend<Task>('PATCH', `/api/tasks/${taskId}`, { project_id: targetProjectId }),
    onSuccess: (_data, { targetProjectId }) => {
      qc.invalidateQueries({ queryKey: taskQueryKey(sourceProjectId) })
      qc.invalidateQueries({ queryKey: taskQueryKey(targetProjectId) })
      qc.invalidateQueries({ queryKey: DASHBOARD_QUERY_KEY })
    },
  })
}

/** Midpoint between two positions. Rebalance signal if gap < threshold. */
export function midpoint(a: number, b: number) {
  return (a + b) / 2
}

/** Rebalance all positions in a column to multiples of 1000. */
export async function rebalanceColumn(
  projectId: string,
  _status: TaskStatus,
  orderedIds: string[],
) {
  await apiSend('POST', '/api/tasks/rebalance', { project_id: projectId, ordered_ids: orderedIds })
}
