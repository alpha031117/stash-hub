// The Claude page's sessions list, kept in Supabase (table claude_sessions,
// migration 0008; the user's choice over the app's browser storage, which is
// tied to the page's address). Only what lists and resumes a session is stored;
// the conversation is rebuilt from Claude Code's own transcript on resume.
// Rows are per machine, since that transcript (and so --resume) only exists
// where the session ran. The local store stays as a cache for chat items.

import { invoke } from '@tauri-apps/api/core'
import { supabase } from '@/lib/supabase'
import { useSessions, type ClaudeSession } from '@/lib/claudeSessions'
import type { PmProject } from '@/hooks/useProjectMemory'

type Row = {
  id: string
  machine: string
  claude_session_id: string
  kind: 'chat' | 'terminal'
  title: string
  account_id: string
  account_label: string
  project: PmProject | null
  model: string | null
  effort: string | null
  permission_mode: string | null
  remote: string | null
  started_at: string
  updated_at?: string
}

const MAX_LOADED = 40
let machine: string | null = null
/** Off when the table is missing (migration not applied) or nobody is signed in. */
let enabled = true
const lastSent = new Map<string, string>()
let queue = new Map<string, Row>()
let timer: ReturnType<typeof setTimeout> | null = null

const saveable = (s: ClaudeSession): s is ClaudeSession & { dbId: string; claudeSessionId: string } =>
  !s.signIn && !!s.dbId && !!s.claudeSessionId

function toRow(s: ClaudeSession & { dbId: string; claudeSessionId: string }): Row {
  return {
    id: s.dbId,
    machine: machine!,
    claude_session_id: s.claudeSessionId,
    kind: s.kind,
    title: s.title,
    account_id: s.accountId,
    account_label: s.accountLabel,
    project: s.project ? { id: s.project.id, name: s.project.name, local_path: s.project.local_path ?? null } : null,
    model: s.model ?? null,
    effort: s.effort ?? null,
    permission_mode: s.permissionMode ?? null,
    remote: s.remote,
    started_at: new Date(s.startedAt).toISOString(),
  }
}
/** What a change is judged on (not updated_at). */
const signature = (r: Row) => JSON.stringify(r)

function fromRow(r: Row): ClaudeSession {
  return {
    id: `saved-${r.id}`,
    dbId: r.id,
    kind: r.kind,
    title: r.title,
    accountId: r.account_id,
    accountLabel: r.account_label,
    project: r.project,
    startedAt: Date.parse(r.started_at) || Date.now(),
    exitCode: null,
    remote: r.remote,
    signIn: false,
    claudeSessionId: r.claude_session_id,
    restored: true,
    model: r.model,
    effort: r.effort,
    permissionMode: r.permission_mode,
  }
}

const missingTable = (e: { code?: string; message?: string }) =>
  e.code === 'PGRST205' || e.code === '42P01' || /claude_sessions/.test(e.message ?? '')

function disable(why: string) {
  if (!enabled) return
  enabled = false
  console.warn(`[claude sessions] not saving to Supabase: ${why}`)
}

async function flush() {
  timer = null
  if (!enabled || !queue.size) return
  const rows = [...queue.values()].map((r) => ({ ...r, updated_at: new Date().toISOString() }))
  queue = new Map()
  const { error } = await supabase.from('claude_sessions').upsert(rows)
  if (error) {
    if (missingTable(error)) disable('apply migration 0008_claude_sessions.sql')
    else console.warn('[claude sessions] save failed', error.message)
    for (const r of rows) lastSent.delete(r.id) // try again on the next change
  }
}

/** Queue every session whose saved fields changed since they were last sent. */
function collect(sessions: ClaudeSession[]) {
  if (!enabled || !machine) return
  for (const s of sessions) {
    if (!saveable(s)) continue
    const row = toRow(s)
    const sig = signature(row)
    if (lastSent.get(row.id) === sig) continue
    lastSent.set(row.id, sig)
    queue.set(row.id, row)
  }
  if (queue.size) timer ??= setTimeout(() => void flush(), 1500)
}

/** Removes a closed session's row (Claude Code's own transcript stays on disk). */
export async function deleteSavedSession(dbId: string) {
  lastSent.delete(dbId)
  queue.delete(dbId)
  if (!enabled) return
  const { error } = await supabase.from('claude_sessions').delete().eq('id', dbId)
  if (error && !missingTable(error)) console.warn('[claude sessions] delete failed', error.message)
}

/**
 * Loads this machine's saved sessions into the list (as saved sessions that
 * resume when opened), uploads the ones only the local cache had, then keeps
 * the table in step with the list. Returns a stop function.
 */
export function startSessionSync(): () => void {
  let stopped = false
  let unsubscribe = () => {}
  enabled = true
  void (async () => {
    const { data: auth } = await supabase.auth.getSession()
    if (!auth.session) return disable('not signed in')
    // Rows are filed by machine: without its name, don't save at all.
    machine = await invoke<string>('machine_name').catch(() => null)
    if (!machine) return disable('could not read this computer\'s name')
    // Older sessions have no row id yet: give them one so they're uploaded below.
    useSessions.setState((s) => ({
      sessions: s.sessions.map((x) => (x.signIn || x.dbId ? x : { ...x, dbId: crypto.randomUUID() })),
    }))
    const { data, error } = await supabase
      .from('claude_sessions')
      .select('*')
      .eq('machine', machine)
      .order('updated_at', { ascending: false })
      .limit(MAX_LOADED)
    if (stopped) return
    if (error) {
      if (missingTable(error)) return disable('apply migration 0008_claude_sessions.sql')
      console.warn('[claude sessions] load failed', error.message)
    }
    const rows = (data ?? []) as Row[]
    // As the list would send them back, so loading alone uploads nothing.
    for (const r of rows) {
      const s = fromRow(r)
      if (saveable(s)) lastSent.set(r.id, signature(toRow(s)))
    }
    useSessions.setState((s) => {
      const have = new Set(s.sessions.map((x) => x.dbId))
      const added = rows.filter((r) => !have.has(r.id)).map(fromRow)
      if (!added.length) return {}
      return { sessions: [...s.sessions, ...added].sort((a, b) => a.startedAt - b.startedAt) }
    })
    collect(useSessions.getState().sessions)
    unsubscribe = useSessions.subscribe((st, prev) => {
      if (st.sessions !== prev.sessions) collect(st.sessions)
    })
  })()
  return () => {
    stopped = true
    unsubscribe()
  }
}
