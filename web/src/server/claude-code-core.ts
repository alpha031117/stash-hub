// Reads Claude Code's local data under ~/.claude. Port of the Tauri backend's
// src-tauri/src/claude_code.rs — output shapes match its camelCase serde JSON.
//
// Layout we rely on:
//   ~/.claude/projects/<slug>/<sessionId>.jsonl   — per-session transcripts
//   ~/.claude/projects/<slug>/memory/MEMORY.md     — memory index
//   ~/.claude/projects/<slug>/memory/*.md          — individual memory facts
//
// Task progress is not stored as a list; it is reconstructed by replaying
// `TaskCreate` / `TaskUpdate` tool calls found inside a session transcript.
//
// Kept free of `server-only` so it can be exercised from a plain Node script;
// import it through `@/server/claude-code` from app code.

import { createReadStream } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import path from 'node:path'

import type {
  CcCounts,
  CcMemory,
  CcMemoryFile,
  CcProject,
  CcProjectDetail,
  CcSession,
  CcStatus,
  CcTask,
  MavisBrain,
  MavisProject,
} from '@/hooks/useClaudeCode'

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
type JsonObject = { [k: string]: Json }

function claudeDir(): string {
  return path.join(homedir(), '.claude')
}

/** Rust `str::lines()`: split on \n, strip a trailing \r, no trailing empty line. */
function lines(s: string): string[] {
  const out = s.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
  if (out.length > 0 && out[out.length - 1] === '' && s.endsWith('\n')) out.pop()
  if (s === '') return []
  return out
}

/** Byte-wise string ordering, like Rust's `String::cmp`. */
function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Rust `Option<String>` ordering: None < Some. */
function cmpOpt(a: string | null, b: string | null): number {
  if (a === null) return b === null ? 0 : -1
  if (b === null) return 1
  return cmpStr(a, b)
}

function asObject(v: unknown): JsonObject | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : null
}

function getStr(v: unknown, key: string): string | null {
  const o = asObject(v)
  const x = o ? o[key] : undefined
  return typeof x === 'string' ? x : null
}

function parseJson(line: string): Json | undefined {
  try {
    return JSON.parse(line) as Json
  } catch {
    return undefined
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory()
  } catch {
    return false
  }
}

async function readText(p: string): Promise<string | null> {
  try {
    return await readFile(p, 'utf8')
  } catch {
    return null
  }
}

/** chrono's `to_rfc3339()` (AutoSi): fraction only when non-zero, `+00:00` offset. */
function rfc3339(d: Date): string {
  const iso = d.toISOString() // YYYY-MM-DDTHH:mm:ss.sssZ
  const base = iso.slice(0, 19)
  const ms = d.getUTCMilliseconds()
  return ms === 0 ? `${base}+00:00` : `${base}.${iso.slice(20, 23)}+00:00`
}

async function mtime(p: string): Promise<Date | null> {
  try {
    return (await stat(p)).mtime
  } catch {
    return null
  }
}

/**
 * Session transcript files are the `*.jsonl` files directly inside a project
 * folder (subdirectories like `memory/` or `<id>/subagents` are ignored).
 */
async function sessionFiles(projectDir: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(projectDir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((e) => e.isFile() && path.extname(e.name) === '.jsonl')
    .map((e) => path.join(projectDir, e.name))
}

/**
 * Scan a transcript for the first `cwd` field — Claude Code stamps the working
 * directory on most message lines, and it is the reliable real path (the folder
 * slug is lossy because `-` is ambiguous with path separators).
 */
async function firstCwd(file: string): Promise<string | null> {
  // Streamed and stopped at the first hit: transcripts run to many MB, and the
  // cwd is stamped near the top.
  const stream = createReadStream(file, { encoding: 'utf8' })
  const rl = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of rl) {
      if (!line.includes('"cwd"')) continue
      const cwd = getStr(parseJson(line), 'cwd')
      if (cwd) return cwd
    }
    return null
  } catch {
    return null
  } finally {
    rl.close()
    stream.destroy()
  }
}

/** Newest session file in a project (by mtime), used to derive the project path. */
async function newestSession(projectDir: string): Promise<string | null> {
  let best: { p: string; m: number } | null = null
  for (const p of await sessionFiles(projectDir)) {
    const m = await mtime(p)
    if (!m) continue
    // `>=` mirrors Rust's max_by_key, which keeps the last of equal maxima.
    if (!best || m.getTime() >= best.m) best = { p, m: m.getTime() }
  }
  return best?.p ?? null
}

async function projectPath(projectDir: string, slug: string): Promise<string> {
  const newest = await newestSession(projectDir)
  return (newest && (await firstCwd(newest))) ?? slug
}

export async function listProjects(): Promise<CcProject[]> {
  const projectsDir = path.join(claudeDir(), 'projects')
  let entries
  try {
    entries = await readdir(projectsDir, { withFileTypes: true })
  } catch {
    // No Claude Code data on this machine yet — return empty, not an error.
    return []
  }

  const out: CcProject[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(projectsDir, entry.name)
    const slug = entry.name
    const files = await sessionFiles(dir)
    if (files.length === 0) continue

    let lastActivity: string | null = null
    for (const f of files) {
      const m = await mtime(f)
      if (!m) continue
      const iso = rfc3339(m)
      if (lastActivity === null || cmpStr(iso, lastActivity) > 0) lastActivity = iso
    }

    const memDir = path.join(dir, 'memory')
    let hasMemory = false
    if (await isDir(memDir)) {
      try {
        hasMemory = (await readdir(memDir)).length > 0
      } catch {
        hasMemory = false
      }
    }

    out.push({
      slug,
      path: await projectPath(dir, slug),
      sessionCount: files.length,
      lastActivity,
      hasMemory,
    })
  }

  // Most recently active project first.
  out.sort((a, b) => cmpOpt(b.lastActivity, a.lastActivity))
  return out
}

/**
 * Lightweight "is the Claude Code integration reachable" probe for Settings.
 * Connected = `~/.claude` exists; also reports project count and whether the
 * Mavis brain is installed.
 */
export async function getStatus(): Promise<CcStatus> {
  const claude = claudeDir()
  if (!(await isDir(claude))) {
    return { available: false, projectCount: 0, mavisInstalled: false }
  }
  const projectCount = (await listProjects()).length
  const cmd = await readText(path.join(claude, 'commands', 'mavis.md'))
  const brainPath = cmd === null ? null : extractBrainPath(cmd)
  const mavisInstalled = brainPath !== null && (await isDir(brainPath))
  return { available: true, projectCount, mavisInstalled }
}

function valueToIdString(v: Json): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  return JSON.stringify(v)
}

/** tool_result `content` is either a string or an array of `{type:text, text}`. */
function toolResultText(item: JsonObject): string {
  const c = item['content']
  if (typeof c === 'string') return c
  if (Array.isArray(c)) {
    return c
      .map((x) => getStr(x, 'text'))
      .filter((t): t is string => t !== null)
      .join('')
  }
  return ''
}

function parseTaskNumber(text: string): string | null {
  const parts = text.split('#')
  if (parts.length < 2) return null
  const digits = /^[0-9]*/.exec(parts[1])![0]
  return digits === '' ? null : digits
}

/** Parse a single transcript into a session summary, reconstructing its task list. */
async function parseSession(file: string): Promise<CcSession | null> {
  const ext = path.extname(file)
  const id = path.basename(file, ext)
  const content = await readText(file)
  if (content === null) return null

  let title: string | null = null
  let lastPrompt: string | null = null
  let startedAt: string | null = null
  let lastActivity: string | null = null
  let messageCount = 0

  // Task reconstruction state.
  const tasks: CcTask[] = []
  const idIndex = new Map<string, number>()
  // tool_use_id of a TaskCreate -> (subject, activeForm), pending its result.
  const pendingCreates = new Map<string, { subject: string; activeForm: string | null }>()

  for (const line of lines(content)) {
    const parsed = parseJson(line)
    if (parsed === undefined) continue
    const v = asObject(parsed)

    switch (getStr(v, 'type')) {
      case 'ai-title': {
        const t = getStr(v, 'aiTitle')
        if (t !== null) title = t
        break
      }
      case 'last-prompt': {
        const p = getStr(v, 'lastPrompt')
        if (p !== null) lastPrompt = p
        break
      }
      case 'user':
      case 'assistant':
        messageCount += 1
        break
    }

    const ts = getStr(v, 'timestamp')
    if (ts !== null) {
      if (startedAt === null) startedAt = ts
      lastActivity = ts
    }

    const contentArr = asObject(v?.['message'])?.['content']
    if (!Array.isArray(contentArr)) continue

    for (const raw of contentArr) {
      const item = asObject(raw)
      if (!item) continue
      const itype = getStr(item, 'type')
      if (itype === 'tool_use') {
        const name = getStr(item, 'name') ?? ''
        const input = asObject(item['input'])
        if (name === 'TaskCreate') {
          const tuId = getStr(item, 'id')
          if (tuId !== null) {
            pendingCreates.set(tuId, {
              subject: getStr(input, 'subject') ?? '(untitled task)',
              activeForm: getStr(input, 'activeForm'),
            })
          }
        } else if (name === 'TaskUpdate') {
          const rawId = input && 'taskId' in input ? input['taskId'] : undefined
          const tid = rawId === undefined ? null : valueToIdString(rawId)
          const st = getStr(input, 'status')
          if (tid !== null && st !== null) {
            const idx = idIndex.get(tid)
            if (idx !== undefined) tasks[idx].status = st
          }
        }
      } else if (itype === 'tool_result') {
        const tuId = getStr(item, 'tool_use_id')
        if (tuId !== null) {
          const pending = pendingCreates.get(tuId)
          if (pending) {
            pendingCreates.delete(tuId)
            // Result reads "Task #N created successfully: ...".
            const taskId = parseTaskNumber(toolResultText(item)) ?? String(tasks.length + 1)
            idIndex.set(taskId, tasks.length)
            tasks.push({
              id: taskId,
              subject: pending.subject,
              status: 'pending',
              activeForm: pending.activeForm,
            })
          }
        }
      }
    }
  }

  const counts: CcCounts = {
    total: tasks.length,
    pending: 0,
    inProgress: 0,
    completed: 0,
    other: 0,
  }
  for (const t of tasks) {
    if (t.status === 'pending') counts.pending += 1
    else if (t.status === 'in_progress') counts.inProgress += 1
    else if (t.status === 'completed') counts.completed += 1
    else counts.other += 1
  }

  return { id, title, lastPrompt, startedAt, lastActivity, messageCount, tasks, counts }
}

function unquote(raw: string): string {
  const s = raw.trim()
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    return s.slice(1, -1)
  }
  return s
}

/**
 * Pull `description` and `metadata.type` out of the YAML frontmatter and return
 * the markdown body after it. Intentionally line-based, not a full YAML parser.
 */
function parseMemoryDoc(raw: string): {
  description: string | null
  memType: string | null
  body: string
} {
  const trimmed = raw.trimStart()
  if (!trimmed.startsWith('---')) {
    return { description: null, memType: null, body: raw.trim() }
  }
  let description: string | null = null
  let memType: string | null = null
  let closed = false
  let fmLineCount = 1 // opening fence
  const all = lines(trimmed)
  for (const line of all.slice(1)) {
    fmLineCount += 1
    const t = line.trim()
    if (t === '---') {
      closed = true
      break
    }
    if (t.startsWith('description:')) {
      description = unquote(t.slice('description:'.length).trim())
    } else if (t.startsWith('type:')) {
      memType = t.slice('type:'.length).trim()
    }
  }
  const body = closed ? all.slice(fmLineCount).join('\n').trim() : raw.trim()
  return { description, memType, body }
}

async function parseMemory(memoryDir: string): Promise<CcMemory> {
  const index = await readText(path.join(memoryDir, 'MEMORY.md'))
  const files: CcMemoryFile[] = []

  let entries: string[] = []
  try {
    entries = await readdir(memoryDir)
  } catch {
    entries = []
  }
  for (const name of entries) {
    if (path.extname(name) !== '.md' || name === 'MEMORY.md') continue
    const raw = await readText(path.join(memoryDir, name))
    if (raw === null) continue
    const { description, memType, body } = parseMemoryDoc(raw)
    files.push({ name, description, memType, body })
  }
  files.sort((a, b) => cmpStr(a.name, b.name))

  return { index, files }
}

export async function getProjectDetail(slug: string): Promise<CcProjectDetail> {
  // The slug is a single folder name under ~/.claude/projects — refuse anything
  // that could walk out of it (the Tauri command only had a trusted local caller).
  if (!slug || slug !== path.basename(slug) || slug === '.' || slug === '..') {
    throw new Error(`unknown Claude Code project: ${slug}`)
  }
  const dir = path.join(claudeDir(), 'projects', slug)
  if (!(await isDir(dir))) {
    throw new Error(`unknown Claude Code project: ${slug}`)
  }

  const projPath = await projectPath(dir, slug)

  const sessions = (await Promise.all((await sessionFiles(dir)).map(parseSession))).filter(
    (s): s is CcSession => s !== null,
  )
  // Most recently active session first — the top one is the "current" work.
  sessions.sort((a, b) => cmpOpt(b.lastActivity, a.lastActivity))

  const memory = await parseMemory(path.join(dir, 'memory'))

  return { slug, path: projPath, memory, sessions }
}

// ---------------------------------------------------------------------------
// Mavis brain integration
//
// "Mavis" is a separate long-term-memory system the user installed. Its brain
// is a markdown repo whose location is declared in ~/.claude/commands/mavis.md.
// We discover the brain path from that command file (rather than hardcoding it)
// and surface per-project records only — each project's index.md (Summary),
// notes.md (Notes/Guardrails), and progress.md (Progress). Each Mavis project's
// `index.md` frontmatter carries a `path:` field that matches a real working
// directory — the same path we derive for Claude Code projects — which lets the
// frontend link the two.
// ---------------------------------------------------------------------------

/**
 * Pull the brain root out of mavis.md. Prefers a backticked path ending in
 * `CLAUDE.md` (e.g. `C:\...\MavisCode\CLAUDE.md`); falls back to the
 * "brain at <path>" phrase in the frontmatter description.
 */
export function extractBrainPath(mavisMd: string): string | null {
  for (const seg of mavisMd.split('`')) {
    const s = seg.trim()
    const lower = s.toLowerCase()
    if (
      lower.endsWith('claude.md') &&
      (s.includes(':\\') || s.includes(':/') || s.startsWith('/'))
    ) {
      const root = s.slice(0, s.length - 'claude.md'.length).replace(/[\\/]+$/, '')
      if (root !== '') return root
    }
  }
  const idx = mavisMd.indexOf('brain at ')
  if (idx !== -1) {
    const rest = mavisMd.slice(idx + 'brain at '.length)
    const m = /[\n.]/.exec(rest)
    const p = rest.slice(0, m ? m.index : rest.length).trim()
    if (p !== '') return p
  }
  return null
}

/** Split a markdown doc into (frontmatter, body). Frontmatter must be a leading `---` … `---` block. */
function splitFrontmatter(raw: string): { fm: string | null; body: string } {
  const trimmed = raw.trimStart()
  if (trimmed.startsWith('---')) {
    const after = trimmed.slice(3)
    const pos = after.indexOf('\n---')
    if (pos !== -1) {
      const fm = after.slice(0, pos).replace(/^[\r\n]+|[\r\n]+$/g, '')
      const rest = after.slice(pos + 4)
      const nl = rest.indexOf('\n')
      const body = nl === -1 ? '' : rest.slice(nl + 1)
      return { fm, body: body.trim() }
    }
  }
  return { fm: null, body: raw.trim() }
}

function fmField(fm: string, key: string): string | null {
  const prefix = `${key}:`
  for (const line of lines(fm)) {
    const t = line.trim()
    if (t.startsWith(prefix)) return unquote(t.slice(prefix.length).trim())
  }
  return null
}

async function readOpt(p: string): Promise<string | null> {
  const s = (await readText(p))?.trim()
  return s ? s : null
}

async function parseMavisProjects(projectsDir: string): Promise<MavisProject[]> {
  // `last_accessed` rides alongside each row for ordering only — it isn't part
  // of the payload the UI consumes, so it never lands in MavisProject.
  let entries
  try {
    entries = await readdir(projectsDir, { withFileTypes: true })
  } catch {
    return []
  }
  const rows: { lastAccessed: string | null; project: MavisProject }[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(projectsDir, entry.name)
    const index = await readText(path.join(dir, 'index.md'))
    if (index === null) continue
    const { fm: maybeFm, body } = splitFrontmatter(index)
    const fm = maybeFm ?? ''
    rows.push({
      lastAccessed: fmField(fm, 'last_accessed'),
      project: {
        name: fmField(fm, 'name') ?? entry.name,
        path: fmField(fm, 'path'),
        description: body,
        progress: (await readOpt(path.join(dir, 'progress.md'))) ?? '',
        notes: (await readOpt(path.join(dir, 'notes.md'))) ?? '',
      },
    })
  }
  // Most recently accessed first.
  rows.sort((a, b) => cmpOpt(b.lastAccessed, a.lastAccessed))
  return rows.map((r) => r.project)
}

export async function getMavisBrain(): Promise<MavisBrain> {
  const notInstalled: MavisBrain = { installed: false, projects: [] }
  const cmdText = await readText(path.join(claudeDir(), 'commands', 'mavis.md'))
  if (cmdText === null) return notInstalled
  const brainPath = extractBrainPath(cmdText)
  if (brainPath === null) return notInstalled
  if (!(await isDir(brainPath))) return notInstalled

  // `brainPath` was resolved above only to locate and validate the install;
  // the UI needs just the per-project records.
  return {
    installed: true,
    projects: await parseMavisProjects(path.join(brainPath, 'projects')),
  }
}
