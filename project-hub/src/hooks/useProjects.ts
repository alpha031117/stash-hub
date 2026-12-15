import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useUiStore } from '@/stores/uiStore'

export type Project = {
  id: string
  company_id: string
  name: string
  description: string | null
  status: 'active' | 'on_hold' | 'completed' | 'archived'
  repo_url: string | null
  calendar_id: string | null
  color: string | null
  /** Project brief, also written to `<local_path>/.stashhub/` for Claude. */
  objectives: string | null
  success_criteria: string | null
  local_path: string | null
  requirement_files: string[]
  created_at: string
  updated_at: string
}

export type ProjectInput = {
  /** Needed only when no company is active ("All companies"). */
  company_id?: string
  name: string
  description?: string | null
  status?: Project['status']
  color?: string
  objectives?: string | null
  success_criteria?: string | null
  local_path?: string | null
  repo_url?: string | null
  requirement_files?: string[]
}

/** `null` = "All companies": every project the user can see (RLS limits it to their companies). */
function projectQueryKey(companyId: string | null) {
  return ['projects', companyId]
}

// Invalidate every company's list (and the all-companies list) on change.
const ALL_PROJECT_LISTS = { queryKey: ['projects'] }

export function useProjects() {
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)

  return useQuery({
    queryKey: projectQueryKey(activeCompanyId),
    queryFn: async () => {
      let query = supabase.from('projects').select('*')
      if (activeCompanyId) query = query.eq('company_id', activeCompanyId)
      const { data, error } = await query.order('created_at')
      if (error) throw error
      return data as Project[]
    },
  })
}

/** The company a project belongs to (also works in "All companies" mode). */
export function useProjectCompanyId(projectId: string | null | undefined) {
  const { data: projects = [] } = useProjects()
  return projects.find((p) => p.id === projectId)?.company_id ?? null
}

export function useCreateProject() {
  const qc = useQueryClient()
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)

  return useMutation({
    mutationFn: async ({ company_id, ...values }: ProjectInput) => {
      const companyId = company_id ?? activeCompanyId
      if (!companyId) throw new Error('Choose a company for this project')
      const { data, error } = await supabase
        .from('projects')
        .insert({ ...values, company_id: companyId })
        .select()
        .single()
      if (error) throw error
      return data as Project
    },
    onSuccess: () => qc.invalidateQueries(ALL_PROJECT_LISTS),
  })
}

export function useUpdateProject() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, ...values }: Partial<ProjectInput> & { id: string }) => {
      const { error } = await supabase
        .from('projects')
        .update(values)
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries(ALL_PROJECT_LISTS),
  })
}

export function useDeleteProject() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('projects').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries(ALL_PROJECT_LISTS),
  })
}
