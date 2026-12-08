// Row types shared by the server data layer and client hooks.
// Mirrors supabase/migrations (project-hub/supabase/migrations).

export type Company = {
  id: string
  name: string
  color: string
  owner_id: string
  created_at: string
}

export type ProjectStatus = 'active' | 'on_hold' | 'completed' | 'archived'

export type Project = {
  id: string
  company_id: string
  name: string
  description: string | null
  status: ProjectStatus
  repo_url: string | null
  calendar_id: string | null
  color: string | null
  created_at: string
  updated_at: string
}

export type ProjectInput = {
  name: string
  description?: string
  status?: ProjectStatus
  color?: string
}

/** Lightweight project row used by dashboard / standup / notes joins. */
export type ProjectRow = { id: string; name: string; company_id: string }

export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'done'
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent'

export type Task = {
  id: string
  project_id: string
  title: string
  description: string | null
  status: TaskStatus
  priority: TaskPriority
  position: number
  due_date: string | null
  assignee_id: string | null
  github_issue_id: string | null
  github_issue_url: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
  blockers: string | null
}

export type TaskInput = {
  title: string
  description?: string | null
  status?: TaskStatus
  priority?: TaskPriority
  due_date?: string | null
  blockers?: string | null
  completed_at?: string | null
}

export type TaskUpdate = Partial<TaskInput> & {
  id: string
  status?: TaskStatus
  priority?: TaskPriority
  position?: number
  completed_at?: string | null
}

export type Tag = {
  id: string
  company_id: string
  name: string
  color: string | null
}

export type Meeting = {
  id: string
  title: string
  starts_at: string
  ends_at: string
  url: string | null
  is_all_day: boolean
}
