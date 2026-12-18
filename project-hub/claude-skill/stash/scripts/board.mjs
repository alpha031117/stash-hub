// progress.md helpers, shared by the stash CLI (stash.mjs) and the StashHub app
// (imported by src/hooks/useBoardSync.ts). Dependency-free on purpose.
//
// progress.md has two marked sections:
//   now   – "Where things stand", written by Claude (`stash.mjs progress --now`)
//   board – a snapshot of the StashHub board, rewritten by StashHub and the CLI
// Text outside the markers is left alone.

export const NOW_START = '<!-- stashhub:now:start -->'
export const NOW_END = '<!-- stashhub:now:end -->'
export const BOARD_START = '<!-- stashhub:board:start -->'
export const BOARD_END = '<!-- stashhub:board:end -->'

export function progressTemplate(name) {
  return [
    `# Progress: ${name}`,
    '',
    '> Shared by every Claude account on this project. Claude keeps "Where things stand" current when it finishes a task;',
    '> StashHub rewrites the "Board" section from the task board, so don\'t edit that part by hand.',
    '',
    '## Where things stand',
    '',
    NOW_START,
    '_Nothing recorded yet. Claude updates this when it finishes a task._',
    NOW_END,
    '',
    BOARD_START,
    '## Board',
    '',
    '_Not synced yet._',
    BOARD_END,
    '',
  ].join('\n')
}

/** Replace the text between `start` and `end` (markers kept); appends the block if missing. */
export function setSection(text, start, end, body) {
  const block = `${start}\n${body.trim()}\n${end}`
  const i = text.indexOf(start)
  const j = i < 0 ? -1 : text.indexOf(end, i)
  if (i < 0 || j < 0) return `${text.replace(/\s*$/, '')}\n\n${block}\n`
  return text.slice(0, i) + block + text.slice(j + end.length)
}

/** Text between the markers, or null. */
export function getSection(text, start, end) {
  const i = text.indexOf(start)
  const j = i < 0 ? -1 : text.indexOf(end, i)
  return i < 0 || j < 0 ? null : text.slice(i + start.length, j).trim()
}

const ORDER = ['in_progress', 'review', 'todo', 'backlog']
const HEADINGS = { in_progress: 'In progress', review: 'In review', todo: 'To do', backlog: 'Backlog' }
const LIMIT = { in_progress: 20, review: 20, todo: 15, backlog: 10 }

function line(t) {
  const bits = [`- \`${String(t.id).slice(0, 8)}\` ${t.title}`]
  if (t.priority === 'high' || t.priority === 'urgent') bits.push(`(${t.priority})`)
  if (t.pr_number) bits.push(`(PR #${t.pr_number}${t.pr_state ? ` ${t.pr_state}` : ''})`)
  else if (t.branch) bits.push(`(branch ${t.branch})`)
  if (t.blockers) bits.push(`— blocked: ${String(t.blockers).split('\n')[0]}`)
  return bits.join(' ')
}

/**
 * Markdown for the board section (no markers). `tasks` are rows of the tasks
 * table: id, title, status, position, priority, completed_at, branch,
 * pr_number, pr_state, blockers. No timestamp, so an unchanged board renders
 * the same text and writers can skip the write.
 */
export function renderBoard(tasks) {
  const out = ['## Board', '']

  // Phase progress, from task titles that start with "Phase N".
  const phases = new Map()
  for (const t of tasks) {
    const m = /^phase\s+(\d+)\b/i.exec(t.title ?? '')
    if (!m) continue
    const p = phases.get(m[1]) ?? { done: 0, total: 0 }
    p.total += 1
    if (t.status === 'done') p.done += 1
    phases.set(m[1], p)
  }
  if (phases.size) {
    const list = [...phases.entries()]
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([n, p]) => `Phase ${n}: ${p.done}/${p.total} done`)
    out.push(`**Phases:** ${list.join(' · ')}`, '')
  }

  for (const status of ORDER) {
    const rows = tasks.filter((t) => t.status === status).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    if (!rows.length) continue
    out.push(`### ${HEADINGS[status]} (${rows.length})`)
    for (const t of rows.slice(0, LIMIT[status])) out.push(line(t))
    if (rows.length > LIMIT[status]) out.push(`- … ${rows.length - LIMIT[status]} more`)
    out.push('')
  }

  const done = tasks
    .filter((t) => t.status === 'done')
    .sort((a, b) => String(b.completed_at ?? '').localeCompare(String(a.completed_at ?? '')))
  if (done.length) {
    out.push(`### Recently done (${Math.min(done.length, 10)} of ${done.length})`)
    for (const t of done.slice(0, 10)) out.push(`${line(t)}${t.completed_at ? ` — ${String(t.completed_at).slice(0, 10)}` : ''}`)
    out.push('')
  }
  if (!tasks.length) out.push('_No tasks yet._')
  return out.join('\n').trim()
}
