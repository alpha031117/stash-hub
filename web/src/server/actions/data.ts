'use server'

import { runAction } from '@/server/action'
import type {
  Company,
  Project,
  ProjectInput,
  Tag,
  Task,
  TaskInput,
  TaskUpdate,
} from '@/lib/types'

// All writes for companies, projects, tasks and tags. Each runs as the signed-in
// user via the cookie session, so RLS policies still apply.

function check<T>({ data, error }: { data: T | null; error: unknown }): T {
  if (error) throw error
  return data as T
}

// ── Companies ────────────────────────────────────────────────────────────────

export async function createCompany(values: { name: string; color: string }) {
  return runAction(async ({ supabase, user }) =>
    check<Company>(
      await supabase
        .from('companies')
        .insert({ name: values.name, color: values.color, owner_id: user.id })
        .select()
        .single(),
    ),
  )
}

export async function updateCompany(id: string, values: { name: string; color: string }) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('companies').update(values).eq('id', id))
  })
}

export async function deleteCompany(id: string) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('companies').delete().eq('id', id))
  })
}

// ── Projects ─────────────────────────────────────────────────────────────────

export async function createProject(companyId: string, values: ProjectInput) {
  return runAction(async ({ supabase }) =>
    check<Project>(
      await supabase
        .from('projects')
        .insert({ ...values, company_id: companyId })
        .select()
        .single(),
    ),
  )
}

export async function updateProject(id: string, values: ProjectInput) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('projects').update(values).eq('id', id))
  })
}

export async function deleteProject(id: string) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('projects').delete().eq('id', id))
  })
}

// ── Tasks ────────────────────────────────────────────────────────────────────

export async function createTask(projectId: string, input: TaskInput) {
  return runAction(async ({ supabase }) => {
    // New task goes to the bottom of its column: max position + 1000.
    const existing = check<{ position: number }[]>(
      await supabase
        .from('tasks')
        .select('position')
        .eq('project_id', projectId)
        .eq('status', input.status ?? 'backlog')
        .order('position', { ascending: false })
        .limit(1),
    )
    const position = (existing[0]?.position ?? 0) + 1000
    return check<Task>(
      await supabase
        .from('tasks')
        .insert({ ...input, project_id: projectId, position })
        .select()
        .single(),
    )
  })
}

export async function updateTask({ id, ...values }: TaskUpdate) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('tasks').update(values).eq('id', id))
  })
}

export async function deleteTask(id: string) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('tasks').delete().eq('id', id))
  })
}

export async function moveTask(taskId: string, targetProjectId: string) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('tasks').update({ project_id: targetProjectId }).eq('id', taskId))
  })
}

/** Rewrite a column's positions to multiples of 1000 in the given order. */
export async function rebalanceColumn(projectId: string, orderedIds: string[]) {
  return runAction(async ({ supabase }) => {
    const updates = orderedIds.map((id, i) => ({
      id,
      project_id: projectId,
      position: (i + 1) * 1000,
    }))
    check(await supabase.from('tasks').upsert(updates, { onConflict: 'id' }))
  })
}

// ── Tags ─────────────────────────────────────────────────────────────────────

export async function createTag(companyId: string, values: { name: string; color?: string }) {
  return runAction(async ({ supabase }) =>
    check<Tag>(
      await supabase
        .from('tags')
        .insert({ ...values, company_id: companyId })
        .select()
        .single(),
    ),
  )
}

export async function deleteTag(id: string) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('tags').delete().eq('id', id))
  })
}

export async function setTaskTags(taskId: string, tagIds: string[]) {
  return runAction(async ({ supabase }) => {
    check(await supabase.from('task_tags').delete().eq('task_id', taskId))
    if (tagIds.length > 0) {
      check(
        await supabase
          .from('task_tags')
          .insert(tagIds.map((tag_id) => ({ task_id: taskId, tag_id }))),
      )
    }
  })
}

// ── Notes images ─────────────────────────────────────────────────────────────

/** Upload an image to the public note-images bucket; returns its public URL. */
export async function uploadNoteImage(formData: FormData) {
  return runAction(async ({ supabase, user }) => {
    const file = formData.get('file')
    if (!(file instanceof File)) throw new Error('No file uploaded')
    if (!file.type.startsWith('image/')) throw new Error('Only images can be uploaded')

    const extFromName = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : null
    const extFromMime = file.type.split('/')[1]?.replace('jpeg', 'jpg')
    const ext = extFromName || extFromMime || 'png'
    const path = `${user.id}/${crypto.randomUUID()}.${ext}`

    const { error } = await supabase.storage
      .from('note-images')
      .upload(path, file, { contentType: file.type, upsert: false })
    if (error) throw error
    return supabase.storage.from('note-images').getPublicUrl(path).data.publicUrl
  })
}
