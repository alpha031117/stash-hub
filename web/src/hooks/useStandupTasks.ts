'use client'

import { useMemo } from 'react'
import { useAllTasks } from '@/hooks/useTasks'
import { useAllProjectRows } from '@/hooks/useProjects'
import { useUiStore } from '@/stores/uiStore'
import { useStandupConfig, useStandupScope } from '@/stores/standupStore'
import { filterToday, filterYesterday, type TaskWithProjectName } from '@/lib/standup'
import type { Task } from '@/hooks/useTasks'

import type { ProjectRow } from '@/lib/types'

export function useStandupTasks() {
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)
  const scope = useStandupScope()
  const config = useStandupConfig(scope)

  const { data: tasks = [], isLoading: tasksLoading } = useAllTasks({ refetchOnMount: 'always' })
  const { data: projects = [], isLoading: projectsLoading } = useAllProjectRows()

  const { yesterday, today } = useMemo(() => {
    const projectMap = new Map(projects.map((p) => [p.id, p]))
    const all: TaskWithProjectName[] = tasks
      .map((t) => {
        const p = projectMap.get(t.project_id)
        if (!p) return null
        if (activeCompanyId && p.company_id !== activeCompanyId) return null
        return { ...t, projectName: p.name }
      })
      .filter((t): t is TaskWithProjectName => t !== null)

    return {
      yesterday: filterYesterday(all, config.lookback),
      today: filterToday(all, config.todoStatuses),
    }
  }, [tasks, projects, activeCompanyId, config.lookback, config.todoStatuses])

  return {
    yesterday,
    today,
    isLoading: tasksLoading || projectsLoading,
  }
}
