import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { create } from 'zustand'
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { openExternal } from '@/lib/github'
import { parseRateLimitEvent, useClaudeUsage } from '@/lib/claudeUsage'
import { usePanel } from '@/lib/claudePanel'
import { projectArg, type PmProject } from '@/hooks/useProjectMemory'
import { deleteSavedSession } from '@/lib/claudeSessionSync'
import {
  REQ,
  applyChatMessage,
  emptyChat,
  itemsFromTranscript,
  nextKey,
  note,
  settingsFromTranscript,
  type ChatItem,
  type ChatState,
} from '@/lib/claudeChat'
import { DEFAULT_PERMISSION_MODE } from '@/lib/claudePrefs'
import { sessionLabel, titleFrom } from '@/lib/sessionGroups'

export type { ChatItem, ChatState, ModelOption, PermissionSuggestion } from '@/lib/claudeChat'

// Claude Code sessions run by StashHub (claude_sessions.rs). Sessions outlive
// the Claude page: the list and chat transcripts live in this store, and each
// terminal's xterm instance lives in a module map, its element parked off
// screen while the page is closed.
//
// Sessions also outlive StashHub: the list, chat transcripts and each
// terminal's last screen are saved (localStorage). The processes end with the
// app, but Claude Code keeps every conversation on disk, so Continue resumes
// it (`--resume <claude session id>`) as the same account in the same project.
// Terminals start with `--session-id` so their id is known up front.

export type SessionKind = 'terminal' | 'chat'

export type ClaudeSession = {
  id: string
  kind: SessionKind
  title: string
  accountId: string
  accountLabel: string
  /** The StashHub project it runs for (in its code folder, else its Stash folder). */
  project: PmProject | null
  startedAt: number
  /** Exit code once the process has ended. */
  exitCode: number | null
  /** Remote Control name (terminal sessions). */
  remote: string | null
  /** A sign-in terminal (`claude auth login`). */
  signIn: boolean
  /** Claude Code's own session id: what Continue resumes. */
  claudeSessionId: string | null
  /** Loaded from an earlier StashHub run: no process behind it until Continue. */
  restored?: boolean
  /** Its row in Supabase's claude_sessions; kept when Continue or a view switch replaces the entry. */
  dbId?: string
  /** Options to start it again with, in either view (chat and terminal keep them in sync). */
  model?: string | null
  permissionMode?: string | null
  effort?: string | null
  /** The model id the chat was using when it switched to the terminal, to tell whether /model changed it there. */
  modelInUse?: string | null
  /** The user named it: its first message no longer renames it. */
  renamed?: boolean
}

export const isRunning = (s: ClaudeSession) => s.exitCode == null && !s.restored

type Store = {
  sessions: ClaudeSession[]
  activeId: string | null
  chats: Record<string, ChatState>
  /** Each terminal's last screen as text (shown for a saved terminal). */
  snapshots: Record<string, string>
  setActive: (id: string | null) => void
}

type Saved = Pick<Store, 'sessions' | 'activeId' | 'chats' | 'snapshots'>

const MAX_SAVED = 40
const MAX_ITEMS = 400

/** A tool item as saved: long output cut, and no copy of the file an edit started from. */
function slimTool(i: Extract<ChatItem, { type: 'tool' }>): ChatItem {
  if (!i.result) return i
  let result = i.result
  if (result.text.length > 4000) result = { ...result, text: `${result.text.slice(0, 4000)}… (cut when saved)` }
  if (result.edit?.original != null) result = { ...result, edit: { ...result.edit, original: null } }
  return result === i.result ? i : { ...i, result }
}

/** A chat as saved: no live state, long tool output cut, pasted images left out (localStorage is small). */
function slimChat(c: ChatState): ChatState {
  const items = c.items
    .slice(-MAX_ITEMS)
    .map((i): ChatItem =>
      i.type === 'tool'
        ? slimTool(i)
        : i.type === 'user' && i.images?.some(Boolean)
          ? { ...i, images: i.images.map(() => '') }
          : i,
    )
  return { ...emptyChat(), ...c, items, busy: false, streaming: '' }
}

// Saving on every change would serialise whole transcripts for each streamed
// word: keep the latest value and write it at most once a second (and on unload).
let pendingSave: { name: string; value: StorageValue<Saved> } | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
function flushSave() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  if (!pendingSave) return
  try {
    localStorage.setItem(pendingSave.name, JSON.stringify(pendingSave.value))
  } catch {
    // storage full: keep running; the next save tries again
  }
  pendingSave = null
}
if (typeof window !== 'undefined') window.addEventListener('beforeunload', flushSave)

const sessionStorage: PersistStorage<Saved> = {
  getItem: (name) => {
    const raw = localStorage.getItem(name)
    if (!raw) return null
    try {
      return JSON.parse(raw) as StorageValue<Saved>
    } catch {
      return null
    }
  },
  setItem: (name, value) => {
    pendingSave = { name, value }
    saveTimer ??= setTimeout(flushSave, 1000)
  },
  removeItem: (name) => localStorage.removeItem(name),
}

export const useSessions = create<Store>()(
  persist(
    (set) => ({
      sessions: [],
      activeId: null,
      chats: {},
      snapshots: {},
      setActive: (id) => set({ activeId: id }),
    }),
    {
      name: 'stashhub-claude-sessions',
      version: 1,
      storage: sessionStorage,
      // Sign-in terminals aren't worth keeping; the newest sessions are.
      partialize: (s): Saved => {
        const keep = s.sessions.filter((x) => !x.signIn).slice(-MAX_SAVED)
        const ids = new Set(keep.map((x) => x.id))
        return {
          sessions: keep,
          activeId: s.activeId && ids.has(s.activeId) ? s.activeId : null,
          chats: Object.fromEntries(
            Object.entries(s.chats)
              .filter(([id]) => ids.has(id))
              .map(([id, c]) => [id, slimChat(c)]),
          ),
          snapshots: Object.fromEntries(Object.entries(s.snapshots).filter(([id]) => ids.has(id))),
        }
      },
      // Nothing saved is running any more.
      merge: (saved, current) => {
        const p = (saved ?? {}) as Partial<Saved>
        return {
          ...current,
          ...p,
          sessions: (p.sessions ?? []).map((x) => (x.exitCode == null ? { ...x, restored: true } : x)),
          chats: Object.fromEntries(Object.entries(p.chats ?? {}).map(([id, c]) => [id, slimChat(c)])),
          snapshots: p.snapshots ?? {},
        }
      },
    },
  ),
)

const patchSession = (id: string, patch: Partial<ClaudeSession>) =>
  useSessions.setState((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, ...patch } : x)) }))

const patchChat = (id: string, fn: (c: ChatState) => Partial<ChatState>) =>
  useSessions.setState((s) => {
    const cur = s.chats[id]
    return cur ? { chats: { ...s.chats, [id]: { ...cur, ...fn(cur) } } } : {}
  })

// ------------------------------------------------------------ events

type SessionEvent = { id: string; kind: 'data' | 'line' | 'stderr' | 'exit'; data: string }

/** Events that arrived before their session was registered (start races). */
const early = new Map<string, SessionEvent[]>()
/** Sessions the user closed: their last events are dropped, not parked. */
const closed = new Set<string>()
let listening: Promise<unknown> | null = null

function ensureListening() {
  listening ??= listen<SessionEvent>('claude-session', (e) => route(e.payload))
  return listening
}

function route(ev: SessionEvent) {
  const term = terminals.get(ev.id)
  const known = term || useSessions.getState().chats[ev.id]
  if (!known) {
    if (closed.has(ev.id)) return
    const list = early.get(ev.id) ?? []
    list.push(ev)
    early.set(ev.id, list)
    return
  }
  if (ev.kind === 'exit') {
    if (shellIds.has(ev.id)) exitedShells.add(ev.id)
    const code = Number(ev.data)
    patchSession(ev.id, { exitCode: Number.isFinite(code) ? code : -1 })
    if (term) {
      term.term.write(`\r\n\x1b[90m[process exited with code ${ev.data}]\x1b[0m\r\n`)
      scheduleSnapshot(ev.id, 300)
    } else
      patchChat(ev.id, (c) => ({
        busy: false,
        items: [...c.items, note(`Claude Code stopped (exit code ${ev.data}).`, code === 0 ? 'info' : 'error')],
      }))
    return
  }
  if (term) {
    if (ev.kind === 'data') {
      term.term.write(ev.data)
      scheduleSnapshot(ev.id)
    }
    return
  }
  if (ev.kind === 'stderr') patchChat(ev.id, (c) => ({ items: [...c.items, note(ev.data, 'error')] }))
  else if (ev.kind === 'line') onChatLine(ev.id, ev.data)
}

function flushEarly(id: string) {
  const list = early.get(id)
  early.delete(id)
  list?.forEach(route)
}

// ------------------------------------------------------------ terminals

type TermEntry = { term: Terminal; fit: FitAddon; el: HTMLDivElement }
const terminals = new Map<string, TermEntry>()

/** Off-screen parking spot for terminals whose view isn't mounted. */
function parking(): HTMLDivElement {
  let el = document.getElementById('claude-term-parking') as HTMLDivElement | null
  if (!el) {
    el = document.createElement('div')
    el.id = 'claude-term-parking'
    el.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;height:500px;overflow:hidden;'
    document.body.appendChild(el)
  }
  return el
}

const TERM_THEME = {
  background: '#0f1117',
  foreground: '#e5e7eb',
  cursor: '#e5e7eb',
  selectionBackground: '#334155',
  black: '#1f2937',
  brightBlack: '#6b7280',
}

/** Saves a terminal's last screen as text, at most every 2 s while it prints. */
const snapshotTimers = new Map<string, ReturnType<typeof setTimeout>>()
function scheduleSnapshot(id: string, delay = 2000) {
  if (snapshotTimers.has(id) || shellIds.has(id)) return
  snapshotTimers.set(
    id,
    setTimeout(() => {
      snapshotTimers.delete(id)
      const t = terminals.get(id)
      if (!t || closed.has(id)) return
      const buf = t.term.buffer.active
      const lines: string[] = []
      for (let i = Math.max(0, buf.length - 400); i < buf.length; i++)
        lines.push(buf.getLine(i)?.translateToString(true) ?? '')
      while (lines.length && !lines.at(-1)!.trim()) lines.pop()
      const text = lines.join('\n')
      useSessions.setState((s) => (s.snapshots[id] === text ? {} : { snapshots: { ...s.snapshots, [id]: text } }))
    }, delay),
  )
}

export const hasTerminal = (id: string) => terminals.has(id)

/** Add a session, or put it in place of an earlier one (Continue). */
function addSession(session: ClaudeSession, replaces: string | undefined, chat?: ChatState) {
  if (replaces) forget(replaces)
  if (!session.signIn) {
    const old = replaces ? useSessions.getState().sessions.find((x) => x.id === replaces) : undefined
    session = { ...session, dbId: old?.dbId ?? crypto.randomUUID() }
  }
  useSessions.setState((s) => {
    const at = replaces ? s.sessions.findIndex((x) => x.id === replaces) : -1
    const sessions = s.sessions.filter((x) => x.id !== replaces)
    sessions.splice(at >= 0 ? at : sessions.length, 0, session)
    const chats = { ...s.chats }
    const snapshots = { ...s.snapshots }
    if (replaces) {
      delete chats[replaces]
      delete snapshots[replaces]
    }
    if (chat) chats[session.id] = chat
    return { sessions, chats, snapshots, activeId: session.id }
  })
}

export type StartTerminal = {
  accountId: string
  accountLabel: string
  project: PmProject | null
  title: string
  args?: string[]
  remote?: string | null
  signIn?: boolean
  /** Claude Code session id to resume. */
  resume?: string | null
  /** The saved session this one continues (it takes its place). */
  replaces?: string
  /** A plain shell for the right panel (not a session: not listed or saved). */
  shell?: boolean
  /** Settings (the permission mode defaults to the one last used). */
  permissionMode?: string | null
  model?: string | null
  effort?: string | null
  /** See ClaudeSession.modelInUse. */
  modelInUse?: string | null
}

/** Shell terminals of the right panel (by id), which aren't sessions. */
const shellIds = new Set<string>()
const exitedShells = new Set<string>()

export async function startTerminal(opts: StartTerminal): Promise<string> {
  await ensureListening()
  const el = document.createElement('div')
  el.style.cssText = 'width:100%;height:100%;'
  parking().appendChild(el)
  const term = new Terminal({
    fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace',
    fontSize: 13,
    cursorBlink: true,
    theme: TERM_THEME,
    scrollback: 5000,
    allowProposedApi: true,
    // Links Claude prints as terminal hyperlinks (OSC 8, e.g. the sign-in URL).
    // xterm's default handler asks with window.confirm, which Tauri doesn't allow.
    linkHandler: { activate: (_e, uri) => void openExternal(uri), allowNonHttpProtocols: false },
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_e, uri) => void openExternal(uri)))
  term.open(el)
  // Copy and paste like Windows Terminal: Ctrl+C copies when text is selected
  // (otherwise it interrupts Claude as usual), Ctrl+V pastes, and
  // Ctrl+Shift+C / Ctrl+Shift+V always copy / paste. Returning false leaves
  // the key to the browser, whose paste event xterm turns into input.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !(e.ctrlKey || e.metaKey) || e.altKey) return true
    const key = e.key.toLowerCase()
    if (key === 'c' && (e.shiftKey || term.hasSelection())) {
      const text = term.getSelection()
      if (text) void navigator.clipboard.writeText(text).catch(() => {})
      if (!e.shiftKey) term.clearSelection()
      e.preventDefault()
      return false
    }
    if (key === 'v') return false
    return true
  })

  // Keystrokes (and xterm's replies to terminal queries) go to the process
  // once its id is known; ConPTY waits for the cursor-position reply at start.
  let id: string | null = null
  const queued: string[] = []
  term.onData((data) => {
    if (id) void invoke('term_write', { id, data }).catch(() => {})
    else queued.push(data)
  })
  term.onResize(({ cols, rows }) => {
    if (id) void invoke('term_resize', { id, cols, rows }).catch(() => {})
  })

  // A known session id makes the terminal resumable after StashHub closes.
  const claudeSessionId = opts.signIn || opts.shell ? null : (opts.resume ?? crypto.randomUUID())
  // A Claude terminal starts with the chat's settings: the same model, effort
  // and permission mode (by default the mode last used, Auto at first).
  const claude = !opts.signIn && !opts.shell
  const permissionMode = claude ? (opts.permissionMode ?? DEFAULT_PERMISSION_MODE) : null
  const model = claude ? (opts.model ?? null) : null
  const effort = claude ? (opts.effort ?? null) : null
  const args = [
    ...(opts.args ?? []),
    ...(claudeSessionId ? (opts.resume ? ['--resume', claudeSessionId] : ['--session-id', claudeSessionId]) : []),
    ...(opts.remote ? ['--remote-control', opts.remote] : []),
    ...(permissionMode ? ['--permission-mode', permissionMode] : []),
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
  ]
  try {
    id = await invoke<string>('term_start', {
      opts: {
        account: opts.accountId,
        project: opts.project ? projectArg(opts.project) : null,
        args,
        cols: term.cols,
        rows: term.rows,
        shell: !!opts.shell,
        // Claude gets the built-in browser's tools, except when signing in.
        browser: !opts.signIn,
      },
    })
  } catch (err) {
    term.dispose()
    el.remove()
    throw err
  }
  terminals.set(id, { term, fit, el })
  if (opts.shell) {
    shellIds.add(id)
    flushEarly(id)
    for (const d of queued.splice(0)) void invoke('term_write', { id, data: d }).catch(() => {})
    return id
  }
  addSession(
    {
      id,
      kind: 'terminal',
      title: opts.title,
      accountId: opts.accountId,
      accountLabel: opts.accountLabel,
      project: opts.project,
      startedAt: Date.now(),
      exitCode: null,
      remote: opts.remote ?? null,
      signIn: !!opts.signIn,
      claudeSessionId,
      permissionMode,
      model,
      effort,
      modelInUse: opts.modelInUse ?? null,
    },
    opts.replaces,
  )
  flushEarly(id)
  for (const d of queued.splice(0)) void invoke('term_write', { id, data: d }).catch(() => {})
  return id
}

/** Show a terminal in `host` (the view calls this on mount). Returns the detach function. */
export function attachTerminal(id: string, host: HTMLElement): () => void {
  const t = terminals.get(id)
  if (!t) return () => {}
  host.appendChild(t.el)
  const refit = () => {
    try {
      t.fit.fit()
    } catch {
      /* not visible yet */
    }
  }
  requestAnimationFrame(refit)
  const ro = new ResizeObserver(refit)
  ro.observe(host)
  t.term.focus()
  return () => {
    ro.disconnect()
    parking().appendChild(t.el)
  }
}

// ------------------------------------------------------------ chats

export type StartChat = {
  accountId: string
  accountLabel: string
  project: PmProject | null
  title: string
  model?: string | null
  permissionMode?: string | null
  effort?: string | null
  /** Claude Code session id to resume. */
  resume?: string | null
  /** The saved session this one continues (it takes its place). */
  replaces?: string
  /** The transcript so far (when continuing). */
  items?: ChatItem[]
  /** Note added after `items` ('' for none). */
  note?: string
  /** With `resume`: a copy of that conversation under a new id (Fork); the original stays as it was. */
  fork?: boolean
  renamed?: boolean
}

export async function startChat(opts: StartChat): Promise<string> {
  await ensureListening()
  // A new chat (or one that never had a mode) starts in the mode last used, Auto at first.
  const permissionMode = opts.permissionMode ?? DEFAULT_PERMISSION_MODE
  // A fork gets its own id up front, so it can be continued before Claude has replied.
  const forkId = opts.fork && opts.resume ? crypto.randomUUID() : null
  const id = await invoke<string>('chat_start', {
    opts: {
      account: opts.accountId,
      project: opts.project ? projectArg(opts.project) : null,
      model: opts.model ?? null,
      permissionMode,
      effort: opts.effort ?? null,
      resume: opts.resume ?? null,
      fork: !!forkId,
      sessionId: forkId,
    },
  })
  const claudeSessionId = forkId ?? opts.resume ?? null
  const after = opts.note ?? 'Continued: Claude Code remembers this conversation.'
  const items = opts.items ? [...opts.items, ...(after ? [note(after, 'info')] : [])] : []
  addSession(
    {
      id,
      kind: 'chat',
      title: opts.title,
      accountId: opts.accountId,
      accountLabel: opts.accountLabel,
      project: opts.project,
      startedAt: Date.now(),
      exitCode: null,
      remote: null,
      signIn: false,
      claudeSessionId,
      model: opts.model ?? null,
      permissionMode,
      effort: opts.effort ?? null,
      ...(opts.renamed ? { renamed: true } : {}),
    },
    opts.replaces,
    { ...emptyChat(), items, claudeSessionId },
  )
  flushEarly(id)
  // The model and effort actually in use (account settings included).
  void refreshSettings(id)
  return id
}

/** Start a saved (or ended) session again where it left off. */
export async function continueSession(id: string): Promise<string> {
  const { sessions, chats } = useSessions.getState()
  const s = sessions.find((x) => x.id === id)
  if (!s?.claudeSessionId) throw new Error('This session has nothing to continue.')
  const base = {
    accountId: s.accountId,
    accountLabel: s.accountLabel,
    project: s.project,
    title: s.title,
    replaces: id,
  }
  // The conversation as Claude Code saved it (a session loaded from the database has no copy here).
  const lines = await invoke<string[] | null>('session_transcript', {
    account: s.accountId,
    sessionId: s.claudeSessionId,
  }).catch(() => null)
  const settings = currentSettings(s, lines)
  if (s.kind === 'terminal')
    return startTerminal({
      ...base,
      ...settings,
      modelInUse: s.modelInUse,
      remote: s.remote,
      resume: s.claudeSessionId,
    })
  return startChat({
    ...base,
    ...settings,
    resume: s.claudeSessionId,
    items: lines?.length ? itemsFromTranscript(lines) : (chats[id]?.items ?? []),
  })
}

/**
 * The model, effort and permission mode a session should start with in its
 * next view. After a terminal, what was changed there (/model, /effort,
 * Shift+Tab) wins: Claude Code's saved record says what it last used. A chat
 * applies its own changes to the session as they're made.
 */
function currentSettings(
  s: ClaudeSession,
  lines: string[] | null,
): { model: string | null; effort: string | null; permissionMode: string | null } {
  const own = { model: s.model ?? null, effort: s.effort ?? null, permissionMode: s.permissionMode ?? null }
  if (s.kind !== 'terminal' || !lines?.length) return own
  const t = settingsFromTranscript(lines)
  return {
    // The record has the full model id; keep the alias picked in the chat unless /model changed it.
    model: t.model && t.model !== s.modelInUse ? t.model : own.model,
    effort: t.effort ?? own.effort,
    permissionMode: t.permissionMode ?? own.permissionMode,
  }
}

/** Names a session (the row menu's Rename). Blank keeps the current name. */
export function renameSession(id: string, title: string) {
  const t = title.trim()
  if (t) patchSession(id, { title: t.slice(0, 120), renamed: true })
}

/**
 * Fork (the row menu): a new chat that starts as a copy of this conversation,
 * under its own id, with the same account, project and settings. The original
 * isn't touched and can keep running. Needs a saved conversation.
 */
export async function forkSession(id: string): Promise<string> {
  const s = useSessions.getState().sessions.find((x) => x.id === id)
  if (!s?.claudeSessionId) throw new Error('Nothing to fork yet: send a message first.')
  const lines = await invoke<string[] | null>('session_transcript', {
    account: s.accountId,
    sessionId: s.claudeSessionId,
  }).catch(() => null)
  if (!lines?.length) throw new Error('Nothing to fork yet: send a message first.')
  return startChat({
    accountId: s.accountId,
    accountLabel: s.accountLabel,
    project: s.project,
    title: `${sessionLabel(s, useSessions.getState().chats[id]?.items)} (fork)`,
    renamed: true,
    ...currentSettings(s, lines),
    resume: s.claudeSessionId,
    fork: true,
    items: itemsFromTranscript(lines),
    note: 'Forked: a copy of the conversation so far. The original is unchanged.',
  })
}

const resuming = new Set<string>()
/**
 * Opens a session from the list. A saved one (no process behind it) resumes
 * straight away with `claude --resume` (the user's request), once.
 */
export function openSession(id: string) {
  useSessions.getState().setActive(id)
  const s = useSessions.getState().sessions.find((x) => x.id === id)
  if (!s?.restored || !s.claudeSessionId || resuming.has(id)) return
  resuming.add(id)
  void continueSession(id)
    .catch((err) =>
      useSessions.setState((st) => {
        const c = st.chats[id] ?? emptyChat()
        return { chats: { ...st.chats, [id]: { ...c, items: [...c.items, note(String(err), 'error')] } } }
      }),
    )
    .finally(() => resuming.delete(id))
}

const send = (id: string, message: unknown) => invoke('chat_send', { id, message })

const control = (id: string, requestId: string, request: Record<string, unknown>) =>
  send(id, { type: 'control_request', request_id: requestId, request })

const refreshSettings = (id: string) => control(id, REQ.settings, { subtype: 'get_settings' }).catch(() => {})

// Settings changed from the composer apply from the next message on, and are
// remembered on the session so Continue starts with them.

/** Switch the chat's model (`default` = the account's default). */
export async function setChatModel(id: string, model: string) {
  patchSession(id, { model: model === 'default' ? null : model })
  await control(id, REQ.change, { subtype: 'set_model', model })
  await refreshSettings(id)
}

export async function setChatEffort(id: string, effort: string) {
  patchSession(id, { effort })
  patchChat(id, () => ({ effort }))
  await control(id, REQ.change, { subtype: 'apply_flag_settings', settings: { effortLevel: effort } })
  await refreshSettings(id)
}

export async function setChatPermissionMode(id: string, mode: string) {
  // This session only: new sessions still start in Auto (the user's request).
  patchSession(id, { permissionMode: mode })
  patchChat(id, () => ({ permissionMode: mode }))
  await control(id, REQ.change, { subtype: 'set_permission_mode', mode })
}

/** An image pasted into the composer, ready to send (base64 without the data: prefix). */
export type ChatImage = { mediaType: string; data: string; url: string }

export async function sendChatMessage(id: string, text: string, images: ChatImage[] = []) {
  // A session is named after its first message, unless the user named it.
  const s = useSessions.getState().sessions.find((x) => x.id === id)
  const first = !useSessions.getState().chats[id]?.items.some((i) => i.type === 'user')
  if (s && first && !s.renamed && text.trim()) patchSession(id, { title: titleFrom(text) })
  patchChat(id, (c) => ({
    busy: true,
    busySince: Date.now(),
    streaming: '',
    items: [
      ...c.items,
      { type: 'user', key: nextKey('user'), text, ...(images.length ? { images: images.map((i) => i.url) } : {}) },
    ],
  }))
  // Images first, then the text, as Claude Code itself sends a pasted screenshot.
  const content = images.length
    ? [
        ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })),
        ...(text ? [{ type: 'text', text }] : []),
      ]
    : text
  try {
    await send(id, { type: 'user', message: { role: 'user', content } })
  } catch (err) {
    patchChat(id, (c) => ({ busy: false, items: [...c.items, note(String(err), 'error')] }))
  }
}

export function interruptChat(id: string) {
  return send(id, {
    type: 'control_request',
    request_id: `stashhub-interrupt-${Date.now()}`,
    request: { subtype: 'interrupt' },
  })
}

export async function answerPermission(id: string, requestId: string, decision: 'allow' | 'always' | 'deny') {
  const chat = useSessions.getState().chats[id]
  const item = chat?.items.find((i) => i.type === 'permission' && i.requestId === requestId)
  if (!item || item.type !== 'permission' || item.decision) return
  const response =
    decision === 'deny'
      ? { behavior: 'deny', message: 'The user denied this in StashHub.' }
      : {
          behavior: 'allow',
          updatedInput: item.input,
          ...(decision === 'always' && item.suggestions.length ? { updatedPermissions: item.suggestions } : {}),
        }
  await send(id, { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
  patchChat(id, (c) => ({
    items: c.items.map((i) => (i.type === 'permission' && i.requestId === requestId ? { ...i, decision } : i)),
  }))
}

/**
 * Answers Claude's AskUserQuestion: allowing the call with the answers added
 * to its input is how Claude Code receives them (checked against the CLI:
 * the tool result reads `"<question>"="<answer>"`). `null` skips: the call is
 * denied and Claude goes on without an answer.
 */
export async function answerQuestion(id: string, requestId: string, answers: Record<string, string> | null) {
  const chat = useSessions.getState().chats[id]
  const item = chat?.items.find((i) => i.type === 'permission' && i.requestId === requestId)
  if (!item || item.type !== 'permission' || item.decision) return
  const response = answers
    ? { behavior: 'allow', updatedInput: { ...item.input, answers } }
    : {
        behavior: 'deny',
        message: 'The user skipped these questions. Go on with your best judgement, or ask in plain text.',
      }
  await send(id, { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
  patchChat(id, (c) => ({
    items: c.items.map((i) =>
      i.type === 'permission' && i.requestId === requestId
        ? { ...i, decision: answers ? 'allow' : 'deny', ...(answers ? { answers } : {}) }
        : i,
    ),
  }))
}

function onChatLine(id: string, line: string) {
  let m: Record<string, unknown>
  try {
    m = JSON.parse(line)
  } catch {
    patchChat(id, (c) => ({ items: [...c.items, note(line, 'info')] }))
    return
  }
  const cur = useSessions.getState().chats[id]
  if (!cur) return
  // Plan usage limits, per account (see claudeUsage.ts).
  const limits = parseRateLimitEvent(m)
  if (limits) {
    const account = useSessions.getState().sessions.find((x) => x.id === id)?.accountId
    if (account) useClaudeUsage.getState().record(account, limits, 'reply')
    return
  }
  const { state, reply } = applyChatMessage(cur, m)
  if (state !== cur) useSessions.setState((s) => ({ chats: { ...s.chats, [id]: state } }))
  // Claude just changed a file: show it in the right panel with the change marked.
  if (m.type === 'user' && state !== cur) {
    const edited = state.items.find(
      (it, i) => it.type === 'tool' && it.result?.edit && !(cur.items[i]?.type === 'tool' && cur.items[i].result),
    )
    if (edited && useSessions.getState().activeId === id) usePanel.getState().showChange(id, edited.key)
  }
  // Remember Claude Code's session id so Continue can resume this chat.
  if (state.claudeSessionId && state.claudeSessionId !== cur.claudeSessionId)
    patchSession(id, { claudeSessionId: state.claudeSessionId })
  if (reply) void send(id, reply).catch(() => {})
}

// ------------------------------------------------------------ both

/** Stop a session's process and drop its terminal, keeping the record. */
function forget(id: string) {
  closed.add(id)
  early.delete(id)
  void invoke('session_stop', { id }).catch(() => {})
  const t = terminals.get(id)
  if (t) {
    t.term.dispose()
    t.el.remove()
    terminals.delete(id)
  }
}

/** Stop the process (if running) and remove the session from the list.
 * Claude Code's own copy of the conversation stays on disk. */
export async function closeSession(id: string) {
  const dbId = useSessions.getState().sessions.find((x) => x.id === id)?.dbId
  forget(id)
  if (dbId) void deleteSavedSession(dbId)
  useSessions.setState((s) => {
    const sessions = s.sessions.filter((x) => x.id !== id)
    const chats = { ...s.chats }
    const snapshots = { ...s.snapshots }
    delete chats[id]
    delete snapshots[id]
    // Next: the newest session of the same account, so the Claude page stays on that account.
    const account = s.sessions.find((x) => x.id === id)?.accountId
    const next = sessions.findLast((x) => x.accountId === account)?.id ?? null
    return { sessions, chats, snapshots, activeId: s.activeId === id ? next : s.activeId }
  })
}

// ------------------------------------------------------------ chat ⇄ terminal

/**
 * Shows a session as a chat or as the Claude Code terminal. They are separate
 * processes, so the current one stops first (two processes must not write to
 * one conversation) and the conversation resumes in the other by its id. A
 * chat is rebuilt from what Claude Code saved, so turns typed in the terminal
 * show up in it. `remote` restarts the terminal with or without Remote Control.
 */
export async function switchView(id: string, to: SessionKind, opts: { remote?: string | null } = {}): Promise<string> {
  const { sessions, chats } = useSessions.getState()
  const s = sessions.find((x) => x.id === id)
  if (!s || s.signIn) throw new Error('This session can’t switch views.')
  forget(id)
  try {
    const lines = s.claudeSessionId
      ? await invoke<string[] | null>('session_transcript', {
          account: s.accountId,
          sessionId: s.claudeSessionId,
        }).catch(() => null)
      : null
    // Nothing saved yet (no message sent): start the conversation fresh.
    const resume = lines?.length ? s.claudeSessionId : null
    const base = {
      accountId: s.accountId,
      accountLabel: s.accountLabel,
      project: s.project,
      title: s.title,
      replaces: id,
    }
    const settings = currentSettings(s, lines)
    if (to === 'terminal')
      return await startTerminal({
        ...base,
        ...settings,
        // The model the chat resolved to, so a /model change in the terminal can be told apart.
        modelInUse: s.kind === 'chat' ? (chats[id]?.model ?? null) : s.modelInUse,
        remote: 'remote' in opts ? opts.remote : s.remote,
        resume,
      })
    return await startChat({
      ...base,
      ...settings,
      resume,
      items: lines?.length ? itemsFromTranscript(lines) : (chats[id]?.items ?? []),
      note: '',
    })
  } catch (err) {
    // The old process is gone: offer Continue instead of a dead view.
    patchSession(id, { restored: true })
    throw err
  }
}

// ------------------------------------------------------------ right panel shell

const shells = new Map<string, string>()

/** The right panel's shell for a project (PowerShell in its folder, as this account): reused while it runs, unless `fresh`. */
export async function openShell(accountId: string, project: PmProject | null, fresh = false): Promise<string> {
  const key = `${accountId}:${project?.id ?? ''}`
  const cur = shells.get(key)
  if (cur && !fresh && terminals.has(cur) && !exitedShells.has(cur)) return cur
  if (cur) {
    forget(cur)
    shellIds.delete(cur)
  }
  const id = await startTerminal({ accountId, accountLabel: '', project, title: 'Terminal', shell: true })
  shells.set(key, id)
  return id
}

export const shellExited = (id: string) => exitedShells.has(id)
