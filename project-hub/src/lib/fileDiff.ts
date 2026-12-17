// How the right panel's Changes tab shows a file Claude edited (pure, no
// React/IO). Claude Code reports each edit as a `structuredPatch` plus the
// file as it was before (see `fileEditFrom` in claudeChat.ts). With that
// original, the whole file is shown with the change marked in place; without
// it (a chat restored after a restart), only the changed hunks.

import type { ChatItem, FileEdit } from '@/lib/claudeChat'

export type DiffRow =
  | { kind: 'same' | 'add' | 'del'; text: string; oldNo: number | null; newNo: number | null }
  /** Unchanged lines left out (hunks-only view). */
  | { kind: 'gap'; count: number | null }

export type EditItem = Extract<ChatItem, { type: 'tool' }> & { result: { edit: FileEdit } }

/** The file edits in a chat, oldest first. */
export function chatEdits(items: ChatItem[]): EditItem[] {
  return items.filter((i): i is EditItem => i.type === 'tool' && !!i.result?.edit)
}

export function editStats(edit: FileEdit): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const h of edit.hunks)
    for (const l of h.lines) {
      if (l.startsWith('+')) added++
      else if (l.startsWith('-')) removed++
    }
  return { added, removed }
}

/** Splits file text into lines the way the patch counts them (a final newline adds no line). */
export function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

function hunkRows(lines: string[], oldStart: number, newStart: number): DiffRow[] {
  const rows: DiffRow[] = []
  let o = oldStart
  let n = newStart
  for (const l of lines) {
    const mark = l[0]
    const text = l.slice(1)
    if (mark === '+') rows.push({ kind: 'add', text, oldNo: null, newNo: n++ })
    else if (mark === '-') rows.push({ kind: 'del', text, oldNo: o++, newNo: null })
    else if (mark === '\\') continue // "\ No newline at end of file"
    else rows.push({ kind: 'same', text, oldNo: o++, newNo: n++ })
  }
  return rows
}

/**
 * The rows to draw for one edit. With the original file: every line of the
 * file after the edit, plus the removed lines where they were. Without it:
 * the hunks, with a gap row for the unchanged lines between them.
 */
export function diffRows(edit: FileEdit): DiffRow[] {
  const hunks = [...edit.hunks].sort((a, b) => a.oldStart - b.oldStart)
  const original = edit.kind === 'create' ? '' : edit.original
  const rows: DiffRow[] = []

  if (original != null) {
    const old = splitLines(original)
    let o = 1 // next original line to copy (1-based)
    let shift = 0 // new line number minus old line number so far
    for (const h of hunks) {
      const start = Math.max(1, h.oldStart)
      for (; o < start && o <= old.length; o++) rows.push({ kind: 'same', text: old[o - 1], oldNo: o, newNo: o + shift })
      rows.push(...hunkRows(h.lines, start, start + shift))
      o = start + h.oldLines
      shift += h.newLines - h.oldLines
    }
    for (; o <= old.length; o++) rows.push({ kind: 'same', text: old[o - 1], oldNo: o, newNo: o + shift })
    return rows
  }

  let next = 1 // first old line not shown yet
  for (const h of hunks) {
    const start = Math.max(1, h.oldStart)
    if (start > next) rows.push({ kind: 'gap', count: start - next })
    rows.push(...hunkRows(h.lines, start, h.newStart))
    next = start + h.oldLines
  }
  // How much follows the last hunk is unknown without the file.
  if (edit.kind === 'update') rows.push({ kind: 'gap', count: null })
  return rows
}

/** `path` relative to `root` ('/' separators), or null when it's outside it. Windows paths compare ignoring case. */
export function relativeTo(root: string, path: string): string | null {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\/\/\?\//, '').replace(/\/+$/, '')
  const r = norm(root)
  const p = norm(path)
  const win = /^[a-z]:\//i.test(r)
  const [rc, pc] = win ? [r.toLowerCase(), p.toLowerCase()] : [r, p]
  if (pc === rc) return ''
  if (!pc.startsWith(`${rc}/`)) return null
  return p.slice(r.length + 1)
}
