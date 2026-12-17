// The Changes panel's diff model (pure, no React/IO). Files come from a
// unified diff (`git diff --no-prefix`, from git_view.rs) or from Claude's
// edits in a chat; both become rows: unchanged, added and removed lines with
// their old and new numbers, and folded "N unmodified lines" gaps that name
// the enclosing function or class (the user's reference) and can be opened.

import { diffRows, editStats, type EditItem } from '@/lib/fileDiff'

export type Hunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  context: string
  lines: string[]
}
export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed'
export type DiffFile = {
  /** Unique within one view. */
  id: string
  path: string
  oldPath: string | null
  status: FileStatus
  binary: boolean
  hunks: Hunk[]
  added: number
  removed: number
  /** Rows already known (a chat edit with its original): gaps hold their lines. */
  rows?: Row[]
}
export type LineRow = { kind: 'same' | 'add' | 'del'; text: string; oldNo: number | null; newNo: number | null }
/**
 * Unchanged lines left out. `lines` when they're known; otherwise `newFrom`..`newTo`
 * (inclusive; null = to the end of the file) to load, with `oldFrom` for the old numbers.
 */
export type GapRow = {
  kind: 'gap'
  id: string
  count: number | null
  context: string
  lines?: LineRow[]
  newFrom: number
  newTo: number | null
  oldFrom: number
}
export type Row = LineRow | GapRow

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/

const unquote = (p: string) =>
  p.startsWith('"') && p.endsWith('"')
    ? p
        .slice(1, -1)
        .replace(/\\(["\\])/g, '$1')
        .replace(/\\t/g, '\t')
    : p

/** Parses `git diff --no-prefix` output (and the untracked-file patches git_view.rs writes the same way). */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = []
  let f: DiffFile | null = null
  let h: Hunk | null = null
  let n = 0
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.startsWith('diff --git ')) {
      f = { id: `f${n++}`, path: '', oldPath: null, status: 'modified', binary: false, hunks: [], added: 0, removed: 0 }
      h = null
      files.push(f)
      // Paths come from ---/+++ or rename lines; this is the fallback (binary files, mode changes).
      const rest = line.slice(11)
      const half = rest.length >= 3 && rest.length % 2 === 1 ? rest.slice(0, (rest.length - 1) / 2) : rest
      f.path = unquote(half)
      continue
    }
    if (!f) continue
    if (h && (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line.startsWith('\\'))) {
      if (line.startsWith('\\')) continue // "\ No newline at end of file"
      h.lines.push(line)
      if (line[0] === '+') f.added++
      else if (line[0] === '-') f.removed++
      continue
    }
    if (line === '') {
      if (h) h.lines.push(' ') // a blank context line can lose its space
      continue
    }
    const m = HUNK.exec(line)
    if (m) {
      h = {
        oldStart: +m[1],
        oldLines: m[2] == null ? 1 : +m[2],
        newStart: +m[3],
        newLines: m[4] == null ? 1 : +m[4],
        context: m[5].trim(),
        lines: [],
      }
      f.hunks.push(h)
    } else if (line.startsWith('new file mode')) f.status = 'added'
    else if (line.startsWith('deleted file mode')) f.status = 'deleted'
    else if (line.startsWith('rename from ')) {
      f.oldPath = unquote(line.slice(12))
      f.status = 'renamed'
    } else if (line.startsWith('rename to ')) f.path = unquote(line.slice(10))
    else if (line.startsWith('Binary files ')) f.binary = true
    else if (line.startsWith('--- ')) {
      const p = unquote(line.slice(4))
      if (p !== '/dev/null') f.oldPath = f.status === 'renamed' ? f.oldPath : p
    } else if (line.startsWith('+++ ')) {
      const p = unquote(line.slice(4))
      if (p !== '/dev/null') f.path = p
      else if (f.oldPath) f.path = f.oldPath
    }
  }
  // Blank lines added above at a hunk's end belong to nothing: drop the extras.
  for (const file of files)
    for (const hk of file.hunks) {
      const want = hk.oldLines
      let have = 0
      for (const l of hk.lines) if (l[0] !== '+') have++
      while (have > want && hk.lines.length && hk.lines[hk.lines.length - 1] === ' ') {
        hk.lines.pop()
        have--
      }
    }
  return files.map((x) => (x.status === 'modified' && x.oldPath === x.path ? { ...x, oldPath: null } : x))
}

/** A chat edit as a file in the view. */
export function fileFromEdit(e: EditItem, id: string): DiffFile {
  const edit = e.result.edit
  const { added, removed } = editStats(edit)
  const rows = edit.original != null || edit.kind === 'create' ? collapse(diffRows(edit).filter(isLine), id) : undefined
  return {
    id,
    path: edit.filePath,
    oldPath: null,
    status: edit.kind === 'create' ? 'added' : 'modified',
    binary: false,
    hunks: edit.hunks.map((h) => ({ ...h, context: '' })),
    added,
    removed,
    rows,
  }
}
const isLine = (r: { kind: string }): r is LineRow => r.kind !== 'gap'

const CONTEXT = 3

/** Folds runs of unchanged lines longer than the context around changes into gaps (lines kept, for opening). */
export function collapse(rows: LineRow[], idBase: string): Row[] {
  const changed = rows.map((r) => r.kind !== 'same')
  const near = rows.map((_, i) => {
    for (let d = -CONTEXT; d <= CONTEXT; d++) if (changed[i + d]) return true
    return false
  })
  const out: Row[] = []
  let run: LineRow[] = []
  const flush = () => {
    if (!run.length) return
    if (run.length <= 2) out.push(...run)
    else
      out.push({
        kind: 'gap',
        id: `${idBase}-g${out.length}`,
        count: run.length,
        context: enclosing(rows, rows.indexOf(run[run.length - 1]) + 1),
        lines: run,
        newFrom: run[0].newNo ?? 0,
        newTo: run[run.length - 1].newNo,
        oldFrom: run[0].oldNo ?? 0,
      })
    run = []
  }
  rows.forEach((r, i) => {
    if (near[i]) {
      flush()
      out.push(r)
    } else run.push(r)
  })
  flush()
  return out
}

const DEFINITION =
  /^\s*(export\s+)?(default\s+)?(public\s+|private\s+|protected\s+|static\s+|abstract\s+|final\s+|async\s+|pub(\([^)]*\))?\s+)*(class|interface|trait|enum|struct|impl|fn|function|def|func|type|module|namespace|object)\b/

/** The nearest definition line (class, function…) above row `at` that isn't indented deeper, like git's hunk context. */
function enclosing(rows: LineRow[], at: number): string {
  const indent = (t: string) => t.length - t.trimStart().length
  let limit = Infinity
  for (let i = Math.min(at, rows.length) - 1; i >= 0; i--) {
    const t = rows[i].text
    if (!t.trim()) continue
    if (indent(t) < limit && DEFINITION.test(t))
      return t
        .trim()
        .replace(/\s*\{\s*$/, '')
        .slice(0, 80)
    limit = Math.min(limit, indent(t) + 1)
  }
  return ''
}

/** Rows for a file from its hunks: gaps between them hold line ranges to load when opened. */
export function hunkRows(file: DiffFile): Row[] {
  if (file.rows) return file.rows
  const rows: Row[] = []
  let newNext = 1
  let oldNext = 1
  file.hunks.forEach((h, i) => {
    const newStart = h.newLines === 0 ? h.newStart + 1 : h.newStart
    const oldStart = h.oldLines === 0 ? h.oldStart + 1 : h.oldStart
    if (newStart > newNext && file.status !== 'added')
      rows.push({
        kind: 'gap',
        id: `${file.id}-g${i}`,
        count: newStart - newNext,
        context: h.context,
        newFrom: newNext,
        newTo: newStart - 1,
        oldFrom: oldNext,
      })
    let o = oldStart
    let n = newStart
    for (const l of h.lines) {
      const text = l.slice(1)
      if (l[0] === '+') rows.push({ kind: 'add', text, oldNo: null, newNo: n++ })
      else if (l[0] === '-') rows.push({ kind: 'del', text, oldNo: o++, newNo: null })
      else rows.push({ kind: 'same', text, oldNo: o++, newNo: n++ })
    }
    newNext = n
    oldNext = o
  })
  if (file.hunks.length && file.status === 'modified')
    rows.push({
      kind: 'gap',
      id: `${file.id}-end`,
      count: null,
      context: '',
      newFrom: newNext,
      newTo: null,
      oldFrom: oldNext,
    })
  return rows
}

/** A gap's lines from the file's new text (the panel loads it when a gap is opened). */
export function gapLines(gap: GapRow, newText: string): LineRow[] {
  if (gap.lines) return gap.lines
  const all = newText.split(/\r?\n/)
  if (all[all.length - 1] === '') all.pop()
  const to = Math.min(gap.newTo ?? all.length, all.length)
  const out: LineRow[] = []
  for (let n = gap.newFrom; n <= to; n++)
    out.push({ kind: 'same', text: all[n - 1] ?? '', oldNo: gap.oldFrom + (n - gap.newFrom), newNo: n })
  return out
}

/**
 * The changed part of a removed line and the added line that replaced it, as
 * [start, end) character ranges: what's left after the shared start and end.
 * Null when the lines have too little in common to be worth marking.
 */
export function changedRanges(del: string, add: string): { del: [number, number]; add: [number, number] } | null {
  if (del === add) return null
  let p = 0
  const max = Math.min(del.length, add.length)
  while (p < max && del[p] === add[p]) p++
  let s = 0
  while (s < max - p && del[del.length - 1 - s] === add[add.length - 1 - s]) s++
  // Snap to word edges so a highlight doesn't start mid-word.
  while (p > 0 && /\w/.test(del[p - 1] ?? '') && /\w/.test(del[p] ?? add[p] ?? '')) p--
  while (s > 0 && /\w/.test(del[del.length - s] ?? '') && /\w/.test(del[del.length - s - 1] ?? '')) s--
  const shared = p + s
  if (shared < Math.min(del.length, add.length) * 0.3) return null
  return { del: [p, del.length - s], add: [p, add.length - s] }
}

/** For each line row, the range to mark (removed lines paired in order with the added lines after them). */
export function pairRanges(rows: Row[]): Map<number, [number, number]> {
  const marks = new Map<number, [number, number]>()
  let i = 0
  while (i < rows.length) {
    if (rows[i].kind !== 'del') {
      i++
      continue
    }
    const dels: number[] = []
    while (i < rows.length && rows[i].kind === 'del') dels.push(i++)
    const adds: number[] = []
    while (i < rows.length && rows[i].kind === 'add') adds.push(i++)
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      const r = changedRanges((rows[dels[k]] as LineRow).text, (rows[adds[k]] as LineRow).text)
      if (r) {
        marks.set(dels[k], r.del)
        marks.set(adds[k], r.add)
      }
    }
  }
  return marks
}

export const fileName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p
export const fileDir = (p: string) => {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.slice(0, -1).join('/')
}
