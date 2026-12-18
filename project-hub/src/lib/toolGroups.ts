// How a chat shows Claude's tool calls: runs of consecutive tool calls fold
// into one group with a one-line summary ("Ran 4 commands, used the browser
// 3 times, 1 failed"), and each call reads as a short sentence ("Clicked [16]",
// "Opened cora.caredoct.com/patient/…") instead of its raw name and input.
// Pure: no React.

import type { ChatItem } from '@/lib/claudeChat'

export type ToolItem = Extract<ChatItem, { type: 'tool' }>
export type Block = { kind: 'item'; item: ChatItem } | { kind: 'tools'; key: string; tools: ToolItem[] }

/**
 * Folds runs of tool calls into groups. Permission prompts that were already
 * answered inside a run are left out (the tool's own result shows what
 * happened); one still waiting for an answer ends the run and stays visible.
 */
export function groupItems(items: ChatItem[]): Block[] {
  const blocks: Block[] = []
  let run: ToolItem[] = []
  let held: ChatItem[] = [] // answered prompts, kept only if the run turns out to have no tools
  const flush = () => {
    if (run.length) blocks.push({ kind: 'tools', key: `g-${run[0].key}`, tools: run })
    else for (const item of held) blocks.push({ kind: 'item', item })
    run = []
    held = []
  }
  for (const item of items) {
    if (item.type === 'tool') run.push(item)
    // An answered question stays in view (it shows the answers); other answered prompts fold away.
    else if (item.type === 'permission' && item.decision && item.tool !== 'AskUserQuestion') held.push(item)
    else {
      flush()
      blocks.push({ kind: 'item', item })
    }
  }
  flush()
  return blocks
}

const BROWSER = 'mcp__stashhub-browser__'

const str = (input: Record<string, unknown>, k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)
/** The first question of an AskUserQuestion call. */
const questionText = (input: Record<string, unknown>) => {
  const q = Array.isArray(input.questions) ? (input.questions[0] as { question?: unknown } | undefined) : undefined
  return typeof q?.question === 'string' ? q.question : ''
}
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p
/** `https://host/path?x` → `host/path`, for reading. */
const shortUrl = (u: string) => {
  try {
    const url = new URL(u)
    return url.host + (url.pathname === '/' ? '' : url.pathname)
  } catch {
    return u
  }
}
/** `mcp__github__list_pull_requests` → `github: list pull requests`. */
const mcpName = (name: string) => {
  const [, server = '', tool = ''] = name.split('__')
  return `${server}: ${tool.replace(/_/g, ' ')}`
}

/** One call as a sentence: `label`, plus an optional highlighted `detail`. */
export function describeTool(name: string, input: Record<string, unknown>): { label: string; detail?: string } {
  if (name.startsWith(BROWSER)) {
    const ref = typeof input.ref === 'number' ? `[${input.ref}]` : 'an element'
    switch (name.slice(BROWSER.length)) {
      case 'navigate':
        return { label: 'Opened', detail: clip(shortUrl(str(input, 'url')), 90) }
      case 'snapshot':
        return { label: 'Read the page' }
      case 'click':
        return { label: `Clicked ${ref}` }
      case 'type':
        return { label: `Typed into ${ref}`, detail: clip(`"${str(input, 'text')}"`, 60) }
      case 'select':
        return { label: `Chose in ${ref}`, detail: `"${str(input, 'option')}"` }
      case 'press':
        return { label: `Pressed ${str(input, 'key')}` }
      case 'scroll':
        return {
          label: typeof input.ref === 'number' ? `Scrolled to ${ref}` : `Scrolled ${str(input, 'direction') || 'down'}`,
        }
      case 'history':
        return {
          label:
            { back: 'Went back', forward: 'Went forward', reload: 'Reloaded the page' }[str(input, 'action')] ??
            'Moved in history',
        }
      case 'wait':
        return str(input, 'text') ? { label: 'Waited for', detail: `"${str(input, 'text')}"` } : { label: 'Waited' }
      case 'screenshot':
        return { label: 'Took a screenshot' }
    }
  }
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return { label: str(input, 'description') || clip(str(input, 'command'), 120) || 'Ran a command' }
    case 'Read':
      return { label: 'Read', detail: base(str(input, 'file_path')) }
    case 'Edit':
    case 'MultiEdit':
      return { label: 'Edited', detail: base(str(input, 'file_path')) }
    case 'Write':
      return { label: 'Wrote', detail: base(str(input, 'file_path')) }
    case 'NotebookEdit':
      return { label: 'Edited', detail: base(str(input, 'notebook_path')) }
    case 'Grep':
      return { label: 'Searched for', detail: clip(str(input, 'pattern'), 80) }
    case 'Glob':
      return { label: 'Looked for files', detail: clip(str(input, 'pattern'), 80) }
    case 'ToolSearch':
      return { label: 'Loaded tools', detail: clip(str(input, 'query').replace(/^select:/, ''), 80) || undefined }
    case 'WebFetch':
      return { label: 'Fetched', detail: clip(shortUrl(str(input, 'url')), 80) }
    case 'WebSearch':
      return { label: 'Searched the web for', detail: clip(str(input, 'query'), 80) }
    case 'Agent':
    case 'Task':
      return { label: 'Ran an agent', detail: clip(str(input, 'description'), 80) || undefined }
    case 'AskUserQuestion':
      return { label: 'Asked you', detail: clip(questionText(input), 80) || undefined }
    case 'TodoWrite':
      return { label: 'Updated the to-do list' }
    case 'Skill':
      return { label: 'Used the skill', detail: str(input, 'skill') }
  }
  if (name.startsWith('mcp__')) return { label: 'Used', detail: mcpName(name) }
  return { label: `Used ${name}` }
}

type Kind = 'command' | 'read' | 'edit' | 'search' | 'browser' | 'web' | 'tools' | 'agent' | 'todo' | 'skill' | 'other'

function kindOf(name: string): Kind {
  if (name.startsWith(BROWSER)) return 'browser'
  if (name === 'Bash' || name === 'PowerShell') return 'command'
  if (name === 'Read') return 'read'
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(name)) return 'edit'
  if (name === 'Grep' || name === 'Glob') return 'search'
  if (name === 'WebFetch' || name === 'WebSearch') return 'web'
  if (name === 'ToolSearch') return 'tools'
  if (name === 'Agent' || name === 'Task') return 'agent'
  if (name === 'TodoWrite') return 'todo'
  if (name === 'Skill') return 'skill'
  return 'other'
}

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The group's line, e.g. "Ran 4 commands, loaded tools, used the browser 3 times". Failures are counted separately. */
export function groupSummary(tools: ToolItem[]): string {
  const count = new Map<Kind, number>()
  const others = new Set<string>()
  for (const t of tools) {
    const k = kindOf(t.name)
    count.set(k, (count.get(k) ?? 0) + 1)
    if (k === 'other') others.add(t.name.startsWith('mcp__') ? mcpName(t.name).split(':')[0] : t.name)
  }
  const n = (k: Kind) => count.get(k) ?? 0
  const parts: string[] = []
  if (n('command')) parts.push(`ran ${plural(n('command'), 'command')}`)
  if (n('read')) parts.push(`read ${plural(n('read'), 'file')}`)
  if (n('edit')) parts.push(`edited ${plural(n('edit'), 'file')}`)
  if (n('search')) parts.push(`searched the code ${times(n('search'))}`)
  if (n('browser')) parts.push(`used the browser ${times(n('browser'))}`)
  if (n('web')) parts.push(`looked things up online ${times(n('web'))}`)
  if (n('tools')) parts.push('loaded tools')
  if (n('agent')) parts.push(`ran ${plural(n('agent'), 'agent')}`)
  if (n('todo')) parts.push('updated the to-do list')
  if (n('skill')) parts.push(`used ${plural(n('skill'), 'skill')}`)
  if (others.size) parts.push(`used ${[...others].join(', ')}`)
  const line = parts.join(', ') || plural(tools.length, 'tool call')
  return line[0].toUpperCase() + line.slice(1)
}
