// The Claude page's session list, grouped by project (the user's reference:
// a project heading with its sessions under it, so one project can have many
// sessions). Pure: no React, no store.

import type { ChatItem } from '@/lib/claudeChat'

/** The fields this module reads (a ClaudeSession has them all). */
type SessionLike = {
  id: string
  title: string
  startedAt: number
  project: { id: string; name: string } | null
  renamed?: boolean
}

export const NEW_SESSION = 'New session'

/** A session title from the first message: its first line, trimmed to ~60 characters. */
export function titleFrom(text: string): string {
  const line = text.trim().split(/\r?\n/)[0].replace(/\s+/g, ' ').trim()
  if (!line) return NEW_SESSION
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line
}

/**
 * What a row shows. Sessions used to be titled with their project's name,
 * which says nothing under that project's heading: those (and unnamed ones)
 * show their first message instead. A name the user gave is kept as it is.
 */
export function sessionLabel(s: SessionLike, items?: ChatItem[]): string {
  if (s.renamed) return s.title
  const auto = !s.title || s.title === NEW_SESSION || s.title === s.project?.name || s.title === 'Claude Code'
  if (!auto) return s.title
  const first = items?.find((i) => i.type === 'user' && i.text.trim())
  return first && first.type === 'user' ? titleFrom(first.text) : NEW_SESSION
}

export type ProjectGroup<S extends SessionLike> = {
  /** The project's id, or '' for sessions with no project. */
  key: string
  name: string
  sessions: S[]
}

/** Sessions by project: the project with the newest session first, newest sessions first within it. */
export function groupByProject<S extends SessionLike>(sessions: S[]): ProjectGroup<S>[] {
  const groups = new Map<string, ProjectGroup<S>>()
  for (const s of [...sessions].sort((a, b) => b.startedAt - a.startedAt)) {
    const key = s.project?.id ?? ''
    let g = groups.get(key)
    if (!g) {
      g = { key, name: s.project?.name ?? 'No project', sessions: [] }
      groups.set(key, g)
    }
    g.sessions.push(s)
  }
  return [...groups.values()]
}
