// The chat's step checklist and "what Claude is doing now" line (the user's
// reference: a card with a bold heading and done / current / pending steps,
// then a live status line with the elapsed time). Steps come from Claude
// Code's own task tools: TaskCreate (its result reads "Task #N created
// successfully: …"), TaskUpdate ({taskId, status, subject?, activeForm?}) and
// the older TodoWrite ({todos: [{content, status, activeForm}]}). Pure: no React.

import type { ChatItem } from '@/lib/claudeChat'
import { describeTool } from '@/lib/toolGroups'

export type StepStatus = 'pending' | 'in_progress' | 'completed'
export type PlanStep = { id: string; subject: string; activeForm: string | null; status: StepStatus }
export type Plan = {
  /** The sentence Claude wrote just before making the list, as the card's heading. */
  title: string | null
  /** That text item's key when the heading is all it said, so it isn't shown twice. */
  titleKey: string | null
  steps: PlanStep[]
}
/** One user message and everything Claude did for it. */
export type Turn = { key: string; items: ChatItem[]; plan: Plan | null; done: ChatItem[] }

const PLAN_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TodoWrite'])
/** Task-list calls show as the checklist, not as tool rows. */
export const isPlanTool = (name: string) => PLAN_TOOLS.has(name)

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const status = (v: unknown): StepStatus | null =>
  v === 'pending' || v === 'in_progress' || v === 'completed' ? v : null

/** The first paragraph of a reply, without bold or heading marks, if it's short enough for a heading. */
function heading(text: string): string | null {
  const first =
    text
      .trim()
      .split(/\n\s*\n/)[0]
      ?.trim() ?? ''
  const plain = first
    .replace(/^#+\s*/, '')
    .replace(/\*\*|__/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain && plain.length <= 240 ? plain : null
}

/**
 * Splits the chat into turns and works out each turn's checklist: the steps
 * created or updated during it, in the order first touched, with their latest
 * state (tasks live for the whole session, so a later turn can finish a step
 * made earlier). A turn's trailing results go in `done`, so the card can sit
 * just before them.
 */
export function chatTurns(items: ChatItem[]): Turn[] {
  const tasks = new Map<string, PlanStep | null>() // null = deleted
  const turns: Turn[] = []
  let cur: ChatItem[] = []
  let touched: string[] = []
  let todos: PlanStep[] | null = null
  let firstPlanAt = -1

  const touch = (id: string) => {
    if (!touched.includes(id)) touched.push(id)
  }
  const finish = () => {
    if (!cur.length) return
    let end = cur.length
    while (end > 0 && cur[end - 1].type === 'result') end--
    const steps = todos ?? touched.map((id) => tasks.get(id)).filter((s): s is PlanStep => !!s)
    let plan: Plan | null = null
    if (steps.length) {
      let title: string | null = null
      let titleKey: string | null = null
      for (let i = firstPlanAt - 1; i >= 0; i--) {
        const it = cur[i]
        if (it.type === 'user') break
        if (it.type === 'text') {
          title = heading(it.text)
          if (
            title &&
            it.text
              .trim()
              .replace(/\*\*|__/g, '')
              .replace(/\s+/g, ' ') === title
          )
            titleKey = it.key
          break
        }
      }
      plan = { title, titleKey, steps }
    }
    turns.push({ key: cur[0].key, items: cur.slice(0, end), plan, done: cur.slice(end) })
    cur = []
    touched = []
    todos = null
    firstPlanAt = -1
  }

  for (const item of items) {
    if (item.type === 'user') finish()
    cur.push(item)
    if (item.type !== 'tool' || !isPlanTool(item.name)) continue
    if (firstPlanAt < 0 && item.name !== 'TaskList' && item.name !== 'TaskGet') firstPlanAt = cur.length - 1
    const input = item.input
    if (item.name === 'TaskCreate') {
      if (item.result?.isError) continue
      const id = item.result?.text.match(/Task #(\S+?) created/)?.[1] ?? `new-${item.key}`
      tasks.set(id, {
        id,
        subject: str(input.subject) ?? str(input.description) ?? 'Step',
        activeForm: str(input.activeForm),
        status: 'pending',
      })
      touch(id)
    } else if (item.name === 'TaskUpdate') {
      const id = str(input.taskId)
      if (!id || item.result?.isError) continue
      if (input.status === 'deleted') {
        tasks.set(id, null)
        continue
      }
      const prev = tasks.get(id) ?? { id, subject: `Step ${id}`, activeForm: null, status: 'pending' as const }
      tasks.set(id, {
        ...prev,
        subject: str(input.subject) ?? prev.subject,
        activeForm: str(input.activeForm) ?? prev.activeForm,
        status: status(input.status) ?? prev.status,
      })
      touch(id)
    } else if (item.name === 'TodoWrite' && Array.isArray(input.todos)) {
      todos = input.todos
        .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
        .map((t, i) => ({
          id: `todo-${i}`,
          subject: str(t.content) ?? `Step ${i + 1}`,
          activeForm: str(t.activeForm),
          status: status(t.status) ?? 'pending',
        }))
    }
  }
  finish()
  return turns
}

/** What Claude is doing right now, for the status line under a working turn. */
export function currentActivity(turn: Turn | undefined, streaming: boolean): string {
  const items = turn?.items ?? []
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.type === 'tool' && !it.result && !isPlanTool(it.name)) {
      const { label, detail } = describeTool(it.name, it.input)
      return detail ? `${label} ${detail}` : label
    }
    if (it.type === 'user') break
  }
  const step = turn?.plan?.steps.find((s) => s.status === 'in_progress')
  if (step) return step.activeForm ?? step.subject
  return streaming ? 'Writing the reply' : 'Thinking'
}

/** 7 → "7s", 118 → "1m 58s", 3720 → "1h 2m". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}
