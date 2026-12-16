// The project memory log (memory.md) as a timeline: entries are
// "## YYYY-MM-DD HH:MM | title" followed by "- by: / - done: / - files: /
// - decisions: / - next:" lines (see the stash skill's memory-add). Pure.

export type TimelineEntry = {
  /** Local date "YYYY-MM-DD", or null when the title has no date. */
  date: string | null
  time: string | null
  title: string
  by: string | null
  done: string | null
  decisions: string | null
  next: string | null
  files: string[]
  /** Lines that aren't one of the fields above (kept as markdown). */
  rest: string
}

export type TimelineDay = { date: string | null; entries: TimelineEntry[] }

type Field = 'by' | 'done' | 'decisions' | 'next' | 'files'

/** "a/{x,y}.rs, b.ts" → ["a/x.rs", "a/y.rs", "b.ts"]: commas inside braces don't split, and braces expand. */
export function splitFiles(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (const c of list) {
    if (c === '{') depth++
    if (c === '}') depth = Math.max(0, depth - 1)
    if (c === ',' && depth === 0) {
      parts.push(cur)
      cur = ''
    } else cur += c
  }
  parts.push(cur)
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => {
      const m = /^(.*)\{([^{}]*)\}(.*)$/.exec(p)
      return m ? m[2].split(',').map((x) => `${m[1]}${x.trim()}${m[3]}`) : [p]
    })
}

export function parseEntry(heading: string, body: string): TimelineEntry {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?\s*(?:\|\s*)?(.*)$/.exec(heading.trim())
  const fields: Partial<Record<Field, string>> = {}
  const rest: string[] = []
  let last: Field | null = null
  for (const line of body.replace(/\r\n/g, '\n').split('\n')) {
    const f = /^\s*[-*]\s+(by|done|decisions|next|files):\s*(.*)$/i.exec(line)
    if (f) {
      last = f[1].toLowerCase() as Field
      fields[last] = f[2].trim()
    } else if (last && /^\s{2,}\S/.test(line)) {
      // A wrapped continuation of the field above.
      fields[last] = `${fields[last]} ${line.trim()}`
    } else {
      last = null
      if (line.trim()) rest.push(line)
    }
  }
  const none = (v?: string) => (v && !/^(none|n\/a|-)\.?$/i.test(v.trim()) ? v.trim() : null)
  return {
    date: m ? m[1] : null,
    time: m?.[2] ?? null,
    title: (m ? m[3] : heading).trim() || heading.trim(),
    by: none(fields.by),
    done: none(fields.done),
    decisions: none(fields.decisions),
    next: none(fields.next),
    files: splitFiles(none(fields.files) ?? ''),
    rest: rest.join('\n').trim(),
  }
}

/** Groups entries (already newest first) by day, keeping their order. */
export function byDay(entries: TimelineEntry[]): TimelineDay[] {
  const days: TimelineDay[] = []
  for (const e of entries) {
    const last = days[days.length - 1]
    if (last && last.date === e.date) last.entries.push(e)
    else days.push({ date: e.date, entries: [e] })
  }
  return days
}

/** "Today", "Yesterday", or e.g. "Mon, 14 Dec 2026". */
export function dayLabel(date: string | null, now = new Date()): string {
  if (!date) return 'Undated'
  const [y, mo, d] = date.split('-').map(Number)
  const day = new Date(y, mo - 1, d)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return day.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: day.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  })
}

/** The last part of a path, for file chips. */
export const fileName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

/** A local date as "YYYY-MM-DD" (what <input type="date"> uses). */
export function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Days back from today, as a From date: 0 = today, 6 = the last 7 days. */
export const daysAgo = (n: number, now = new Date()) =>
  isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n))

/**
 * Entries dated from `from` to `to`, both inclusive ("YYYY-MM-DD"; empty = open
 * ended). Undated entries only show when there's no range at all.
 */
export function inRange<T extends { date: string | null }>(entries: T[], from: string, to: string): T[] {
  if (!from && !to) return entries
  return entries.filter((e) => !!e.date && (!from || e.date >= from) && (!to || e.date <= to))
}
