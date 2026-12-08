import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Company, Project, ProjectRow, Tag, Task } from '@/lib/types'

// Read queries. Each runs as the signed-in user (RLS applies).

function check<T>({ data, error }: { data: T | null; error: unknown }): T {
  if (error) throw error
  return data as T
}

export async function listCompanies(db: SupabaseClient) {
  return check<Company[]>(await db.from('companies').select('*').order('created_at'))
}

export async function listProjects(db: SupabaseClient, companyId: string) {
  return check<Project[]>(
    await db.from('projects').select('*').eq('company_id', companyId).order('created_at'),
  )
}

export async function listAllProjectRows(db: SupabaseClient) {
  return check<ProjectRow[]>(await db.from('projects').select('id, name, company_id'))
}

export async function listTasks(db: SupabaseClient, projectId: string) {
  return check<Task[]>(
    await db.from('tasks').select('*').eq('project_id', projectId).order('position'),
  )
}

export async function listAllTasks(db: SupabaseClient) {
  return check<Task[]>(await db.from('tasks').select('*'))
}

export async function listTags(db: SupabaseClient, companyId: string) {
  return check<Tag[]>(
    await db.from('tags').select('*').eq('company_id', companyId).order('name'),
  )
}

export async function listTaskTagIds(db: SupabaseClient, taskId: string) {
  const rows = check<{ tag_id: string }[]>(
    await db.from('task_tags').select('tag_id').eq('task_id', taskId),
  )
  return rows.map((r) => r.tag_id)
}
