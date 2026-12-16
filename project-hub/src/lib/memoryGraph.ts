import type { Task } from '@/hooks/useTasks'
import type { PmEntry } from '@/hooks/useProjectMemory'

// Memory graph: a network of the project's memory.md entries, tasks, PRs and
// branches. Pure (no React / IO) so it can be unit-tested.
//
// Links come from data the agents already write:
//   memory entry → task    the entry mentions the task's short id (e.g. dbcc8281)
//   memory entry → PR      "PR #4" or a …/pull/4 link
//   memory entry → branch  the entry mentions a branch name a task is on
//   task → PR, task → branch   the task's pr_number / branch (stash CLI)
//   memory entry → next entry  the timeline thread (drawn faintly)

export type NodeKind = 'memory' | 'task' | 'pr' | 'branch'
export type EdgeKind = 'mentions' | 'pr' | 'branch' | 'sequence'

export type GraphNode = {
  id: string
  kind: NodeKind
  label: string
  /** ISO date (YYYY-MM-DD) where one is known. */
  date: string | null
  phase: number | null
  entry?: PmEntry
  task?: Task
  pr?: { number: number; url: string | null; state: string | null }
  branch?: string
}

export type GraphEdge = { source: string; target: string; kind: EdgeKind }
export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] }

const phaseOf = (title: string) => {
  const m = /^phase\s+(\d+)\b/i.exec(title)
  return m ? Number(m[1]) : null
}

/** "2026-12-15 23:34 | Phase 5 verified" → date + title. */
export function parseEntryTitle(title: string): { date: string | null; label: string } {
  const m = /^(\d{4}-\d{2}-\d{2})(?:\s+\d{1,2}:\d{2})?\s*\|\s*(.*)$/.exec(title.trim())
  return m ? { date: m[1], label: m[2].trim() || title } : { date: null, label: title.trim() }
}

export function buildGraph(entries: PmEntry[], tasks: Task[]): Graph {
  const nodes = new Map<string, GraphNode>()
  const edges = new Map<string, GraphEdge>()
  const addEdge = (source: string, target: string, kind: EdgeKind) => {
    if (source === target) return
    const key = `${source}|${target}|${kind}`
    if (!edges.has(key)) edges.set(key, { source, target, kind })
  }
  const prNode = (number: number, url: string | null, state: string | null) => {
    const id = `pr:${number}`
    const cur = nodes.get(id)
    if (cur) {
      // A task's link beats a bare mention: it knows the URL and state.
      if (url && !cur.pr!.url) cur.pr!.url = url
      if (state && !cur.pr!.state) cur.pr!.state = state
      return id
    }
    nodes.set(id, { id, kind: 'pr', label: `PR #${number}`, date: null, phase: null, pr: { number, url, state } })
    return id
  }
  const branchNode = (name: string) => {
    const id = `branch:${name}`
    if (!nodes.has(id)) nodes.set(id, { id, kind: 'branch', label: name, date: null, phase: null, branch: name })
    return id
  }

  for (const t of tasks) {
    const id = `task:${t.id}`
    nodes.set(id, {
      id,
      kind: 'task',
      label: t.title,
      date: (t.completed_at ?? t.created_at ?? '').slice(0, 10) || null,
      phase: phaseOf(t.title),
      task: t,
    })
    if (t.pr_number) addEdge(id, prNode(t.pr_number, t.pr_url ?? null, t.pr_state ?? null), 'pr')
    if (t.branch) addEdge(id, branchNode(t.branch), 'branch')
  }

  const shortIds = new Map(tasks.map((t) => [t.id.slice(0, 8).toLowerCase(), `task:${t.id}`]))
  const branches = [...new Set(tasks.map((t) => t.branch).filter((b): b is string => !!b))]
  // PR number → the repo URL prefix from any linked task, to build links for mentioned-only PRs.
  const repoPrefix = tasks.find((t) => t.pr_url)?.pr_url?.replace(/\/pull\/\d+.*$/, '') ?? null

  let prev: string | null = null
  entries.forEach((e, i) => {
    const id = `memory:${i}`
    const { date, label } = parseEntryTitle(e.title)
    nodes.set(id, { id, kind: 'memory', label, date, phase: phaseOf(label), entry: e })
    if (prev) addEdge(prev, id, 'sequence')
    prev = id

    const text = `${e.title}\n${e.body}`
    for (const m of text.toLowerCase().matchAll(/\b([0-9a-f]{8})\b/g)) {
      const task = shortIds.get(m[1])
      if (task) addEdge(id, task, 'mentions')
    }
    for (const m of text.matchAll(/(?:\bPR\s*#|\/pull\/)(\d+)/gi)) {
      const n = Number(m[1])
      addEdge(id, prNode(n, repoPrefix ? `${repoPrefix}/pull/${n}` : null, null), 'mentions')
    }
    for (const b of branches) if (text.includes(b)) addEdge(id, branchNode(b), 'mentions')
  })

  // A PR's date: the latest date of what links to it.
  const all = [...nodes.values()]
  const out = [...edges.values()]
  for (const n of all) {
    if (n.kind === 'memory' || n.kind === 'task') continue
    const dates = out
      .filter((e) => e.target === n.id)
      .map((e) => nodes.get(e.source)?.date)
      .filter((d): d is string => !!d)
      .sort()
    n.date = dates.at(-1) ?? null
    n.phase = out
      .filter((e) => e.target === n.id)
      .map((e) => nodes.get(e.source)?.phase)
      .find((p) => p != null) ?? null
  }
  return { nodes: all, edges: out }
}

export type GraphFilter = {
  phase: number | null
  branch: string | null
  from: string | null
  to: string | null
  /** Drop nodes with no links (other than the timeline thread). */
  hideUnlinked: boolean
}

export const NO_FILTER: GraphFilter = { phase: null, branch: null, from: null, to: null, hideUnlinked: true }

/** Neighbours through real links (the timeline thread doesn't count). */
export function neighbours(g: Graph, id: string): Set<string> {
  const out = new Set<string>()
  for (const e of g.edges) {
    if (e.kind === 'sequence') continue
    if (e.source === id) out.add(e.target)
    if (e.target === id) out.add(e.source)
  }
  return out
}

export function filterGraph(g: Graph, f: GraphFilter): Graph {
  let keep = new Set(g.nodes.map((n) => n.id))
  const byId = new Map(g.nodes.map((n) => [n.id, n]))

  // Phase / branch: the matching tasks (or the branch), plus everything one link away.
  const seeds = (pred: (n: GraphNode) => boolean) => {
    const s = new Set(g.nodes.filter(pred).map((n) => n.id))
    for (const id of [...s]) for (const nb of neighbours(g, id)) s.add(nb)
    return s
  }
  if (f.phase != null) {
    const s = seeds((n) => n.kind === 'task' && n.phase === f.phase)
    keep = new Set([...keep].filter((id) => s.has(id)))
  }
  if (f.branch) {
    const s = seeds((n) => n.id === `branch:${f.branch}` || (n.kind === 'task' && n.task?.branch === f.branch))
    keep = new Set([...keep].filter((id) => s.has(id)))
  }
  if (f.from || f.to) {
    keep = new Set(
      [...keep].filter((id) => {
        const n = byId.get(id)!
        if (n.kind === 'pr' || n.kind === 'branch') return true // decided below by their links
        if (!n.date) return false
        return (!f.from || n.date >= f.from) && (!f.to || n.date <= f.to)
      }),
    )
  }

  const linked = (id: string) =>
    g.edges.some((e) => e.kind !== 'sequence' && ((e.source === id && keep.has(e.target)) || (e.target === id && keep.has(e.source))))
  // PRs and branches only appear next to something that's shown.
  keep = new Set([...keep].filter((id) => !['pr', 'branch'].includes(byId.get(id)!.kind) || linked(id)))
  if (f.hideUnlinked) keep = new Set([...keep].filter((id) => byId.get(id)!.kind === 'memory' || linked(id)))

  const nodes = g.nodes.filter((n) => keep.has(n.id))
  const edges = g.edges.filter((e) => keep.has(e.source) && keep.has(e.target))
  // Re-thread the timeline across memory entries the filter removed.
  const mem = nodes.filter((n) => n.kind === 'memory')
  const thread: GraphEdge[] = mem.slice(1).map((n, i) => ({ source: mem[i].id, target: n.id, kind: 'sequence' }))
  return { nodes, edges: [...edges.filter((e) => e.kind !== 'sequence'), ...thread] }
}

// ---------------------------------------------------------------- explore

/**
 * "360" exploration: the centre, its neighbours, and the neighbours of every
 * expanded node that is itself visible (repeated until nothing changes, so a
 * collapse also hides what was only reachable through it).
 */
export function exploreVisible(g: Graph, center: string, expanded: Set<string>): Set<string> {
  if (!g.nodes.some((n) => n.id === center)) return new Set()
  const visible = new Set([center])
  for (;;) {
    const before = visible.size
    for (const id of [center, ...expanded]) {
      if (!visible.has(id)) continue
      for (const nb of neighbours(g, id)) visible.add(nb)
    }
    if (visible.size === before) return visible
  }
}

/** The subgraph made of `ids` (timeline thread dropped: it only helps the overview). */
export function subgraph(g: Graph, ids: Set<string>): Graph {
  return {
    nodes: g.nodes.filter((n) => ids.has(n.id)),
    edges: g.edges.filter((e) => e.kind !== 'sequence' && ids.has(e.source) && ids.has(e.target)),
  }
}

/** The newest memory entry, else the first node: where exploring starts. */
export function defaultCenter(g: Graph): string | null {
  const mem = g.nodes.filter((n) => n.kind === 'memory')
  return mem.at(-1)?.id ?? g.nodes[0]?.id ?? null
}

/** Two-letter code drawn inside a node. */
export const NODE_CODE: Record<NodeKind, string> = { memory: 'Me', task: 'Tk', pr: 'PR', branch: 'Br' }

// ---------------------------------------------------------------- layout

export type Point = { x: number; y: number }

/** Small seeded PRNG so the same graph always lays out the same way. */
function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

function hash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

const IDEAL: Record<EdgeKind, number> = { mentions: 90, pr: 70, branch: 80, sequence: 60 }
const STRENGTH: Record<EdgeKind, number> = { mentions: 0.05, pr: 0.08, branch: 0.06, sequence: 0.02 }

/**
 * Force-directed layout (repulsion + springs + gravity), run to rest up front
 * so the picture is stable instead of animating. Deterministic for a given
 * graph. O(n²) per step, fine for a few hundred nodes.
 */
export function layoutGraph(
  g: Graph,
  iterations = 300,
  /** Keep these nodes where they are (e.g. already on screen); new nodes start next to a placed neighbour. */
  fixed?: Map<string, Point>,
  /** Node spacing: bigger nodes need more room. */
  spacing = 1,
): Map<string, Point> {
  const n = g.nodes.length
  const pos = new Map<string, Point>()
  if (!n) return pos
  const rand = rng(hash(g.nodes.map((x) => x.id).join(',')))
  const radius = 40 * spacing * Math.sqrt(n)
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  const pinned = new Uint8Array(n)
  const index = new Map(g.nodes.map((x, i) => [x.id, i]))
  g.nodes.forEach((node, i) => {
    const p = fixed?.get(node.id)
    if (p) {
      xs[i] = p.x
      ys[i] = p.y
      pinned[i] = 1
      return
    }
    // Start beside a neighbour that's already placed, so expansions grow outwards.
    const anchor = fixed && g.edges
      .map((e) => (e.source === node.id ? e.target : e.target === node.id ? e.source : null))
      .map((id) => (id ? fixed.get(id) : undefined))
      .find(Boolean)
    const a = rand() * Math.PI * 2
    const r = anchor ? 120 * spacing : radius * Math.sqrt(rand())
    xs[i] = (anchor?.x ?? 0) + Math.cos(a) * r
    ys[i] = (anchor?.y ?? 0) + Math.sin(a) * r
  })
  const links = g.edges
    .map((e) => ({ a: index.get(e.source)!, b: index.get(e.target)!, kind: e.kind }))
    .filter((l) => l.a != null && l.b != null)

  const fx = new Float64Array(n)
  const fy = new Float64Array(n)
  const REPULSE = 2200 * spacing * spacing
  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations
    fx.fill(0)
    fy.fill(0)
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = xs[i] - xs[j]
        let dy = ys[i] - ys[j]
        let d2 = dx * dx + dy * dy
        if (d2 < 0.01) {
          dx = rand() - 0.5
          dy = rand() - 0.5
          d2 = 0.01
        }
        const f = REPULSE / d2
        const d = Math.sqrt(d2)
        fx[i] += (dx / d) * f
        fy[i] += (dy / d) * f
        fx[j] -= (dx / d) * f
        fy[j] -= (dy / d) * f
      }
    }
    for (const l of links) {
      const dx = xs[l.b] - xs[l.a]
      const dy = ys[l.b] - ys[l.a]
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01
      const f = (d - IDEAL[l.kind] * spacing) * STRENGTH[l.kind]
      fx[l.a] += (dx / d) * f
      fy[l.a] += (dy / d) * f
      fx[l.b] -= (dx / d) * f
      fy[l.b] -= (dy / d) * f
    }
    const maxStep = 12 * cool + 0.5
    for (let i = 0; i < n; i++) {
      if (pinned[i]) continue
      // Gravity keeps disconnected pieces on screen.
      fx[i] -= xs[i] * 0.01
      fy[i] -= ys[i] * 0.01
      const m = Math.sqrt(fx[i] * fx[i] + fy[i] * fy[i])
      const s = m > maxStep ? maxStep / m : 1
      xs[i] += fx[i] * s
      ys[i] += fy[i] * s
    }
  }
  g.nodes.forEach((x, i) => pos.set(x.id, { x: xs[i], y: ys[i] }))
  return pos
}
