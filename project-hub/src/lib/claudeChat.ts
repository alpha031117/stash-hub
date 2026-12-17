// Chat transcript model for Claude Code's stream-json output (pure, no
// React/IO, so it can be unit-tested). claudeSessions.ts feeds it.

export type PermissionSuggestion = Record<string, unknown>

/** One hunk of Claude Code's `structuredPatch` (lines start with ' ', '-' or '+'). */
export type PatchHunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }

/**
 * What a file edit (Edit, MultiEdit, Write) changed, from the tool result's
 * `tool_use_result`. `original` is the file before the edit; it isn't saved
 * with the session (it can be large), so a restored chat shows the hunks only.
 */
export type FileEdit = {
  filePath: string
  /** create = a new file (every line added). */
  kind: 'create' | 'update'
  hunks: PatchHunk[]
  original?: string | null
}

export type ChatItem =
  | {
      type: 'user'
      key: string
      text: string
      /** Pasted images as data URLs; '' for one dropped when the chat was saved. */
      images?: string[]
    }
  | { type: 'text'; key: string; text: string }
  | {
      type: 'tool'
      key: string
      name: string
      input: Record<string, unknown>
      result?: { text: string; isError: boolean; edit?: FileEdit }
    }
  | {
      type: 'permission'
      key: string
      requestId: string
      /** The name shown (Claude Code's display name when it gives one). */
      toolName: string
      /** The tool's real name, e.g. AskUserQuestion (questions show as a card, not a permission prompt). */
      tool?: string
      input: Record<string, unknown>
      description: string | null
      suggestions: PermissionSuggestion[]
      decision?: 'allow' | 'always' | 'deny'
      /** A question's answers, by question text (once answered). */
      answers?: Record<string, string>
    }
  | {
      type: 'result'
      key: string
      isError: boolean
      text: string | null
      costUsd: number | null
      durationMs: number | null
    }
  | { type: 'note'; key: string; text: string; tone: 'info' | 'error' }

/** A model Claude Code offers (from its initialize response). */
export type ModelOption = {
  /** What `set_model` / `--model` take: default, opus, sonnet, … */
  value: string
  /** Short name, e.g. "Opus 5.5". */
  label: string
  description: string
  resolvedModel: string | null
  efforts: string[]
  /** An older version (listed by its full model id). */
  older: boolean
}

export type ChatState = {
  items: ChatItem[]
  /** Text of the reply being streamed. */
  streaming: string
  busy: boolean
  /** When the current turn started (ms), for the working line's timer. */
  busySince?: number | null
  claudeSessionId: string | null
  model: string | null
  permissionMode: string | null
  /** Models this account can use, once Claude Code has started. */
  models: ModelOption[]
  /** Effort level in use (from `get_settings`). */
  effort: string | null
}

export const emptyChat = (): ChatState => ({
  items: [],
  streaming: '',
  busy: false,
  claudeSessionId: null,
  model: null,
  permissionMode: null,
  models: [],
  effort: null,
})

/** Request ids StashHub sends; their responses update the chat's settings. */
export const REQ = { init: 'stashhub-init', settings: 'stashhub-settings', change: 'stashhub-change' } as const

function parseModels(list: unknown): ModelOption[] {
  if (!Array.isArray(list)) return []
  return list
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof x.value === 'string')
    .map((x) => {
      const value = x.value as string
      const displayName = typeof x.displayName === 'string' ? x.displayName : value
      const raw = typeof x.description === 'string' ? x.description : ''
      // Descriptions come as "For complex work…" or "Opus 5.5 · For complex work…",
      // depending on the account: the name is in displayName, the rest is the tagline.
      const dot = raw.indexOf('·')
      const named = dot >= 0 ? raw.slice(0, dot).trim() : ''
      const tagline = dot >= 0 ? raw.slice(dot + 1).trim() : raw.trim()
      const isDefault = value === 'default'
      return {
        value,
        label: isDefault ? 'Default' : named || displayName,
        description: isDefault ? [named || null, 'recommended'].filter(Boolean).join(' · ') : tagline,
        resolvedModel: typeof x.resolvedModel === 'string' ? x.resolvedModel : null,
        efforts:
          x.supportsEffort && Array.isArray(x.supportedEffortLevels) ? (x.supportedEffortLevels as string[]) : [],
        // Aliases (opus, sonnet, …) are the current models; full ids are older versions.
        older: !isDefault && value.startsWith('claude-'),
      }
    })
}

let noteSeq = 0
export const nextKey = (prefix: string) => `${prefix}-${++noteSeq}`
export const note = (text: string, tone: 'info' | 'error'): ChatItem => ({
  type: 'note',
  key: `note-${++noteSeq}`,
  text,
  tone,
})

/** Text out of a tool_result's content (a string or a list of blocks). */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content
      .map((b) =>
        b && typeof b === 'object' && 'text' in b
          ? String((b as { text: unknown }).text)
          : b?.type === 'image'
            ? '[image]'
            : '',
      )
      .filter(Boolean)
      .join('\n')
  return ''
}

function isHunk(h: unknown): h is PatchHunk {
  if (!h || typeof h !== 'object') return false
  const x = h as Record<string, unknown>
  return typeof x.oldStart === 'number' && typeof x.newStart === 'number' && Array.isArray(x.lines)
}

/**
 * A file edit out of a tool result's structured result: `tool_use_result` in
 * stream-json, `toolUseResult` in a saved transcript. Exported for tests.
 */
export function fileEditFrom(r: unknown): FileEdit | undefined {
  if (!r || typeof r !== 'object') return undefined
  const x = r as Record<string, unknown>
  if (typeof x.filePath !== 'string' || !Array.isArray(x.structuredPatch)) return undefined
  const original = typeof x.originalFile === 'string' ? x.originalFile : null
  let hunks: PatchHunk[] = x.structuredPatch.filter(isHunk).map((h) => ({
    oldStart: h.oldStart,
    oldLines: h.oldLines ?? 0,
    newStart: h.newStart,
    newLines: h.newLines ?? 0,
    lines: h.lines.map(String),
  }))
  // A new file comes with an empty patch: every line of its content is added.
  const create = x.type === 'create'
  if (create && !hunks.length && typeof x.content === 'string') {
    const lines = x.content.replace(/\r?\n$/, '').split(/\r?\n/)
    hunks = [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map((l) => `+${l}`) }]
  }
  if (!hunks.length) return undefined
  return { filePath: x.filePath, kind: create ? 'create' : 'update', hunks, original }
}

/** Data URLs of a message's base64 image blocks. */
export function imageUrls(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  return (content as Array<Record<string, unknown>>)
    .filter((b) => b?.type === 'image')
    .map((b) => b.source as { type?: string; media_type?: string; data?: string } | undefined)
    .filter((src) => src?.type === 'base64' && !!src.data)
    .map((src) => `data:${src!.media_type ?? 'image/png'};base64,${src!.data}`)
}

/** Applies one stream-json message from Claude Code to the chat. Exported for tests. */
export function applyChatMessage(c: ChatState, m: Record<string, unknown>): { state: ChatState; reply?: unknown } {
  const type = m.type
  if (type === 'system') {
    if (m.subtype === 'init') {
      return {
        state: {
          ...c,
          claudeSessionId: (m.session_id as string) ?? null,
          model: (m.model as string) ?? null,
          permissionMode: (m.permissionMode as string) ?? null,
        },
      }
    }
    if (m.subtype === 'permission_denied' && typeof m.message === 'string') {
      return { state: { ...c, items: [...c.items, note(m.message, 'error')] } }
    }
    return { state: c }
  }
  if (type === 'stream_event') {
    const ev = m.event as { type?: string; delta?: { type?: string; text?: string } } | undefined
    if (ev?.type === 'message_start') return { state: { ...c, streaming: '' } }
    if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text)
      return { state: { ...c, streaming: c.streaming + ev.delta.text } }
    return { state: c }
  }
  if (type === 'assistant') {
    const msg = m.message as { id?: string; content?: Array<Record<string, unknown>> } | undefined
    if (m.parent_tool_use_id) return { state: c } // a subagent's inner turn
    const items = [...c.items]
    for (const [i, b] of (msg?.content ?? []).entries()) {
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        items.push({ type: 'text', key: `${msg?.id ?? noteSeq++}-${i}-${items.length}`, text: b.text })
      } else if (b.type === 'tool_use') {
        items.push({
          type: 'tool',
          key: String(b.id),
          name: String(b.name),
          input: (b.input as Record<string, unknown>) ?? {},
        })
      }
    }
    return { state: { ...c, items, streaming: '' } }
  }
  if (type === 'user') {
    const content = (m.message as { content?: unknown })?.content
    if (!Array.isArray(content)) return { state: c }
    let items = c.items
    const blocks = (content as Array<Record<string, unknown>>).filter((b) => b.type === 'tool_result')
    // The structured result belongs to the message's tool result (one per message).
    const edit = blocks.length === 1 ? fileEditFrom(m.tool_use_result ?? m.toolUseResult) : undefined
    for (const b of blocks) {
      const result = { text: resultText(b.content), isError: !!b.is_error, ...(edit && !b.is_error ? { edit } : {}) }
      items = items.map((it) => (it.type === 'tool' && it.key === b.tool_use_id ? { ...it, result } : it))
    }
    return { state: { ...c, items } }
  }
  if (type === 'control_response') {
    const r = m.response as
      { subtype?: string; request_id?: string; response?: Record<string, unknown>; error?: string } | undefined
    if (!r) return { state: c }
    if (r.subtype === 'error') {
      // Only StashHub's own requests get a response; say when a setting didn't take.
      return {
        state: {
          ...c,
          items: [...c.items, note(`Claude Code couldn't apply that: ${r.error ?? 'unknown error'}`, 'error')],
        },
      }
    }
    const res = r.response ?? {}
    if (r.request_id === REQ.init) {
      const models = parseModels(res.models)
      const mode = typeof res.current_permission_mode === 'string' ? res.current_permission_mode : c.permissionMode
      return { state: { ...c, models: models.length ? models : c.models, permissionMode: mode } }
    }
    if (r.request_id === REQ.settings) {
      const applied = (res.applied ?? {}) as { model?: unknown; effort?: unknown }
      return {
        state: {
          ...c,
          model: typeof applied.model === 'string' ? applied.model : c.model,
          effort: typeof applied.effort === 'string' ? applied.effort : null,
        },
      }
    }
    if (typeof res.model === 'string') return { state: { ...c, model: res.model } }
    if (typeof res.mode === 'string') return { state: { ...c, permissionMode: res.mode } }
    return { state: c }
  }
  if (type === 'control_request') {
    const req = m.request as Record<string, unknown> | undefined
    const requestId = String(m.request_id)
    if (req?.subtype === 'can_use_tool') {
      return {
        state: {
          ...c,
          items: [
            ...c.items,
            {
              type: 'permission',
              key: `perm-${requestId}`,
              requestId,
              toolName: String(req.display_name ?? req.tool_name),
              tool: String(req.tool_name),
              input: (req.input as Record<string, unknown>) ?? {},
              description: typeof req.description === 'string' ? req.description : null,
              // Only suggestions that last for this session: StashHub never saves a rule to settings files.
              suggestions: Array.isArray(req.permission_suggestions)
                ? (req.permission_suggestions as PermissionSuggestion[]).filter((x) => x.destination === 'session')
                : [],
            },
          ],
        },
      }
    }
    // Nothing else is set up by StashHub (no SDK hooks or MCP servers): say so
    // instead of leaving Claude Code waiting.
    return {
      state: c,
      reply: {
        type: 'control_response',
        response: { subtype: 'error', request_id: requestId, error: `StashHub doesn't handle ${String(req?.subtype)}` },
      },
    }
  }
  if (type === 'result') {
    const isError = !!m.is_error
    return {
      state: {
        ...c,
        busy: false,
        streaming: '',
        items: [
          ...c.items,
          {
            type: 'result',
            key: `result-${++noteSeq}`,
            isError,
            text: isError ? String(m.result ?? m.subtype ?? 'error') : null,
            costUsd: typeof m.total_cost_usd === 'number' ? m.total_cost_usd : null,
            durationMs: typeof m.duration_ms === 'number' ? m.duration_ms : null,
          },
        ],
      },
    }
  }
  return { state: c }
}

/**
 * The model, effort and permission mode Claude Code last used in a saved
 * conversation: each reply records its model and effort, each user turn its
 * permission mode, and a `permission-mode` line marks a change (Shift+Tab).
 * Used when a session goes from the terminal back to chat. Pure.
 */
export function settingsFromTranscript(lines: string[]): {
  model: string | null
  effort: string | null
  permissionMode: string | null
} {
  const out = { model: null as string | null, effort: null as string | null, permissionMode: null as string | null }
  for (const line of lines) {
    let m: Record<string, unknown>
    try {
      m = JSON.parse(line)
    } catch {
      continue
    }
    if (m.isSidechain) continue
    if ((m.type === 'user' || m.type === 'permission-mode') && typeof m.permissionMode === 'string')
      out.permissionMode = m.permissionMode
    if (m.type === 'assistant') {
      const model = (m.message as { model?: unknown } | undefined)?.model
      // "<synthetic>" marks a message Claude Code wrote itself (an error, an interruption).
      if (typeof model === 'string' && model && !model.startsWith('<')) out.model = model
      if (typeof m.effort === 'string' && m.effort) out.effort = m.effort
    }
  }
  return out
}

/**
 * Chat items from the conversation Claude Code saved (its `<session>.jsonl`
 * lines, as `session_transcript` returns them), so a chat can show turns that
 * happened in the terminal. Pure.
 */
export function itemsFromTranscript(lines: string[]): ChatItem[] {
  let c = emptyChat()
  for (const line of lines) {
    let m: Record<string, unknown>
    try {
      m = JSON.parse(line)
    } catch {
      continue
    }
    // Subagent turns, injected context and compaction summaries aren't the conversation.
    if (m.isSidechain || m.isMeta || m.isCompactSummary || m.isVisibleInTranscriptOnly) continue
    const message = m.message as { content?: unknown } | undefined
    if (m.type === 'assistant') {
      c = applyChatMessage(c, { type: 'assistant', message }).state
      continue
    }
    if (m.type !== 'user') continue
    const content = message?.content
    const texts =
      typeof content === 'string'
        ? [content]
        : Array.isArray(content)
          ? (content as Array<Record<string, unknown>>)
              .filter((b) => b.type === 'text' && typeof b.text === 'string')
              .map((b) => b.text as string)
          : []
    // Images go with the first line the user typed in that message.
    let images = imageUrls(content)
    for (const t of texts) {
      const text = t.trim()
      // Slash-command output, reminders and other tagged context: not something the user typed.
      if (!text || text.startsWith('<')) continue
      const item: ChatItem = text.startsWith('[Request interrupted')
        ? note('Stopped by you.', 'info')
        : { type: 'user', key: nextKey('user'), text, ...(images.length ? { images } : {}) }
      if (item.type === 'user') images = []
      c = { ...c, items: [...c.items, item] }
    }
    // Images sent with no text.
    if (images.length) c = { ...c, items: [...c.items, { type: 'user', key: nextKey('user'), text: '', images }] }
    if (Array.isArray(content))
      c = applyChatMessage(c, { type: 'user', message, toolUseResult: m.toolUseResult }).state
  }
  return c.items
}
