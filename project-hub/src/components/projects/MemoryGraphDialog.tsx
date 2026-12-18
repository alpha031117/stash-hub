import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Crosshair,
  ExternalLink,
  Filter,
  GitBranch,
  Layers,
  Loader2,
  Map as MapIcon,
  MoveHorizontal,
  Network,
  Scan,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Project } from '@/hooks/useProjects'
import { useTasks } from '@/hooks/useTasks'
import { memoryAvailable, useProjectMemoryEntries } from '@/hooks/useProjectMemory'
import {
  buildGraph,
  defaultCenter,
  exploreVisible,
  filterGraph,
  layoutGraph,
  neighbours,
  NODE_CODE,
  NO_FILTER,
  subgraph,
  type Graph,
  type GraphFilter,
  type GraphNode,
  type Point,
} from '@/lib/memoryGraph'
import { openExternal } from '@/lib/github'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Markdown } from '@/components/Markdown'

// Memory graph: a network of the project's memory entries, tasks, PRs and
// branches (model and layout: lib/memoryGraph.ts). It opens around one node
// ("explore": + / − on a node shows or hides its links) and can show
// everything at once.

type Tone = { tint: string; strong: string }

const MEMORY_TONE: Tone = { tint: '#ede9fe', strong: '#7c3aed' }
const BRANCH_TONE: Tone = { tint: '#ccfbf1', strong: '#0f766e' }
const UNKNOWN_TONE: Tone = { tint: '#f4f4f5', strong: '#52525b' }
const TASK_TONE: Record<string, Tone> = {
  backlog: { tint: '#f1f5f9', strong: '#64748b' },
  todo: { tint: '#e2e8f0', strong: '#475569' },
  in_progress: { tint: '#dbeafe', strong: '#2563eb' },
  review: { tint: '#fef3c7', strong: '#b45309' },
  done: { tint: '#dcfce7', strong: '#15803d' },
}
const PR_TONE: Record<string, Tone> = {
  open: { tint: '#dcfce7', strong: '#15803d' },
  draft: { tint: '#f1f5f9', strong: '#64748b' },
  merged: { tint: '#f3e8ff', strong: '#7e22ce' },
  closed: { tint: '#fee2e2', strong: '#b91c1c' },
}
const STATUS_LABEL: Record<string, string> = {
  backlog: 'Backlog',
  todo: 'To do',
  in_progress: 'In progress',
  review: 'In review',
  done: 'Done',
}

function tone(n: GraphNode): Tone {
  if (n.kind === 'memory') return MEMORY_TONE
  if (n.kind === 'branch') return BRANCH_TONE
  if (n.kind === 'pr') return PR_TONE[n.pr?.state ?? ''] ?? UNKNOWN_TONE
  return TASK_TONE[n.task?.status ?? ''] ?? UNKNOWN_TONE
}

const ALL = '__all__' // the "no filter" choice in the dropdowns
const R = 24 // node radius
const R_CENTER = 34
const SPACING = 2.2 // the layout's unit distances, scaled for these node sizes

const short = (text: string, max = 30) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

type Props = { project: Project; open: boolean; onOpenChange: (open: boolean) => void }

export function MemoryGraphDialog({ project, open, onOpenChange }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[min(94vw,1500px)] h-[90vh] flex flex-col gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Network className="size-4" />
            Memory graph: {project.name}
          </DialogTitle>
          <DialogDescription>
            Memory entries, tasks, PRs and branches, linked where an entry mentions a task id or PR and by each
            task's PR and branch. Use + and − on a node to show or hide its links.
          </DialogDescription>
        </DialogHeader>
        {!memoryAvailable ? (
          <p className="text-sm text-muted-foreground">The memory graph is only available in the desktop app.</p>
        ) : (
          open && <GraphView project={project} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function GraphView({ project }: { project: Project }) {
  const entries = useProjectMemoryEntries(project)
  const tasks = useTasks(project.id)
  const [filter, setFilter] = useState<GraphFilter>(NO_FILTER)
  const [mode, setMode] = useState<'explore' | 'all'>('explore')
  const [centerChoice, setCenterChoice] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [panel, setPanel] = useState<'filters' | 'legend' | null>('legend')
  // Bumped when the whole picture changes (mode, filters, Fit): the canvas refits.
  const [fitToken, setFitToken] = useState(0)

  const full = useMemo(
    () => (entries.data && tasks.data ? buildGraph(entries.data, tasks.data) : null),
    [entries.data, tasks.data],
  )
  const filtered = useMemo(() => (full ? filterGraph(full, filter) : null), [full, filter])
  const center = filtered && centerChoice && filtered.nodes.some((n) => n.id === centerChoice)
    ? centerChoice
    : filtered
      ? defaultCenter(filtered)
      : null
  const visible = useMemo(
    () => (filtered && center ? exploreVisible(filtered, center, expanded) : null),
    [filtered, center, expanded],
  )
  const shown = useMemo(
    () => (!filtered ? null : mode === 'all' || !visible ? filtered : subgraph(filtered, visible)),
    [filtered, mode, visible],
  )

  const phases = useMemo(
    () => [...new Set((full?.nodes ?? []).filter((n) => n.kind === 'task' && n.phase != null).map((n) => n.phase!))].sort((a, b) => a - b),
    [full],
  )
  const branches = useMemo(() => (full?.nodes ?? []).filter((n) => n.kind === 'branch').map((n) => n.branch!).sort(), [full])

  if (entries.isError || tasks.isError) {
    return <p className="text-sm text-destructive">{String(entries.error ?? tasks.error)}</p>
  }
  if (!full || !filtered || !shown) return <Loader2 className="size-5 animate-spin text-muted-foreground" />

  const filtersOn = filter.phase != null || !!filter.branch || !!filter.from || !!filter.to || !filter.hideUnlinked
  const changeFilter = (f: GraphFilter) => {
    setFilter(f)
    setExpanded(new Set())
    setFitToken((t) => t + 1)
  }
  const exploreFrom = (id: string) => {
    setMode('explore')
    setCenterChoice(id)
    setExpanded(new Set())
    setSelected(id)
    setFitToken((t) => t + 1)
  }
  const toggle = (id: string) => {
    if (id === center) {
      setExpanded(new Set()) // − on the centre: back to just its neighbours
      return
    }
    setExpanded((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const hiddenLinks = (id: string) => [...neighbours(filtered, id)].some((nb) => !visible?.has(nb))
  const selectedNode = selected ? full.nodes.find((n) => n.id === selected) ?? null : null
  const count = (kind: GraphNode['kind']) => shown.nodes.filter((n) => n.kind === kind).length
  const field = 'h-7 px-2 text-xs'

  return (
    <div className="flex-1 min-h-0 flex gap-3">
      <div className="relative flex-1 min-w-0 rounded-lg border bg-muted/30 overflow-hidden">
        {shown.nodes.length === 0 ? (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            Nothing matches these filters.
          </p>
        ) : (
          <GraphCanvas
            graph={shown}
            center={mode === 'explore' ? center : null}
            selected={selected}
            fitToken={fitToken}
            toggleFor={(n) =>
              mode !== 'explore' ? null : n.id === center ? (expanded.size ? 'minus' : null) : expanded.has(n.id) ? 'minus' : hiddenLinks(n.id) ? 'plus' : null
            }
            onToggle={toggle}
            onSelect={setSelected}
            onExplore={exploreFrom}
          />
        )}

        {/* Toolbar */}
        <div className="absolute left-3 top-3 flex flex-col gap-2" onPointerDown={(e) => e.stopPropagation()}>
          <div className="flex flex-col rounded-lg border bg-card shadow-sm">
            <ToolButton title="Fit width" onClick={() => window.dispatchEvent(new CustomEvent('mg-fit', { detail: 'width' }))}>
              <MoveHorizontal />
            </ToolButton>
            <ToolButton title="Fit to screen" onClick={() => setFitToken((t) => t + 1)}>
              <Scan />
            </ToolButton>
            <ToolButton title="Zoom in" onClick={() => window.dispatchEvent(new CustomEvent('mg-zoom', { detail: 1.25 }))}>
              <ZoomIn />
            </ToolButton>
            <ToolButton title="Zoom out" onClick={() => window.dispatchEvent(new CustomEvent('mg-zoom', { detail: 0.8 }))}>
              <ZoomOut />
            </ToolButton>
            <ToolButton title="Legend" active={panel === 'legend'} onClick={() => setPanel(panel === 'legend' ? null : 'legend')}>
              <MapIcon />
            </ToolButton>
          </div>
          <div className="flex flex-col rounded-lg border bg-card shadow-sm">
            <ToolButton
              title={mode === 'explore' ? 'Show everything' : 'Explore from one node'}
              active={mode === 'all'}
              onClick={() => {
                setMode(mode === 'explore' ? 'all' : 'explore')
                setFitToken((t) => t + 1)
              }}
            >
              {mode === 'explore' ? <Network /> : <Crosshair />}
            </ToolButton>
          </div>
          <div className="flex flex-col rounded-lg border bg-card shadow-sm">
            <ToolButton title="Filters" active={panel === 'filters'} dot={filtersOn} onClick={() => setPanel(panel === 'filters' ? null : 'filters')}>
              <Filter />
            </ToolButton>
          </div>
        </div>

        {panel === 'filters' && (
          <div
            className="absolute left-16 top-3 w-64 space-y-2 rounded-lg border bg-card p-3 text-xs shadow-md"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="font-medium">Filters</div>
            <Select
              value={filter.phase == null ? ALL : String(filter.phase)}
              onValueChange={(v) => changeFilter({ ...filter, phase: v === ALL ? null : Number(v) })}
            >
              <SelectTrigger size="sm" className="w-full text-xs">
                <Layers className="size-3.5 text-muted-foreground" />
                <SelectValue>{(v: string) => (v === ALL ? 'All phases' : `Phase ${v}`)}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                <SelectItem value={ALL} className="text-xs">
                  All phases
                </SelectItem>
                {phases.map((p) => (
                  <SelectItem key={p} value={String(p)} className="text-xs">
                    Phase {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={filter.branch ?? ALL}
              onValueChange={(v) => changeFilter({ ...filter, branch: v === ALL ? null : (v as string) })}
            >
              <SelectTrigger size="sm" className="w-full text-xs" title={filter.branch ?? 'All branches'}>
                <GitBranch className="size-3.5 text-muted-foreground" />
                <SelectValue>
                  {(v: string) => (
                    <span className={cn('truncate', v !== ALL && 'font-mono')}>{v === ALL ? 'All branches' : v}</span>
                  )}
                </SelectValue>
              </SelectTrigger>
              {/* Drop below the trigger and size to the names; long ones truncate. */}
              <SelectContent alignItemWithTrigger={false} align="start" className="w-auto min-w-56 max-w-80">
                <SelectItem value={ALL} className="text-xs">
                  All branches
                </SelectItem>
                {branches.map((b) => (
                  <SelectItem key={b} value={b} className="text-xs" title={b}>
                    <span className="block max-w-[16.5rem] truncate font-mono">{b}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-muted-foreground">
                From
                <Input type="date" className={field} value={filter.from ?? ''} onChange={(e) => changeFilter({ ...filter, from: e.target.value || null })} />
              </label>
              <label className="space-y-1 text-muted-foreground">
                To
                <Input type="date" className={field} value={filter.to ?? ''} onChange={(e) => changeFilter({ ...filter, to: e.target.value || null })} />
              </label>
            </div>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={filter.hideUnlinked} onChange={(e) => changeFilter({ ...filter, hideUnlinked: e.target.checked })} />
              Hide tasks with no links
            </label>
            {filtersOn && (
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => changeFilter(NO_FILTER)}>
                Reset filters
              </Button>
            )}
          </div>
        )}

        {panel === 'legend' && <Legend />}

        <div className="pointer-events-none absolute right-3 top-3 rounded-md border bg-card/90 px-2 py-1 text-[11px] text-muted-foreground">
          {count('memory')} entries · {count('task')} tasks · {count('pr')} PRs · {count('branch')} branches
          {mode === 'explore' && filtered.nodes.length > shown.nodes.length && ` · ${filtered.nodes.length - shown.nodes.length} hidden`}
        </div>
      </div>

      <aside className="w-80 shrink-0 overflow-y-auto rounded-lg border bg-card p-4 text-sm">
        {selectedNode ? (
          <Details node={selectedNode} graph={full} isCenter={mode === 'explore' && selectedNode.id === center} onSelect={setSelected} onExplore={exploreFrom} />
        ) : (
          <div className="space-y-2 text-muted-foreground">
            <p>Click a node to see its details and what it's linked to.</p>
            <p>
              <b className="text-foreground">+</b> shows a node's links, <b className="text-foreground">−</b> hides them
              again. Double-click a node to explore from it.
            </p>
          </div>
        )}
      </aside>
    </div>
  )
}

function ToolButton({
  title,
  active,
  dot,
  onClick,
  children,
}: {
  title: string
  active?: boolean
  dot?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cn(
        'relative flex size-10 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground first:rounded-t-lg last:rounded-b-lg [&_svg]:size-5',
        active && 'bg-muted text-foreground',
      )}
    >
      {children}
      {dot && <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-red-500" />}
    </button>
  )
}

type View = { x: number; y: number; k: number }

function GraphCanvas({
  graph,
  center,
  selected,
  fitToken,
  toggleFor,
  onToggle,
  onSelect,
  onExplore,
}: {
  graph: Graph
  center: string | null
  selected: string | null
  fitToken: number
  toggleFor: (n: GraphNode) => 'plus' | 'minus' | null
  onToggle: (id: string) => void
  onSelect: (id: string | null) => void
  onExplore: (id: string) => void
}) {
  // Layout is kept between renders: nodes already on screen stay put and new
  // ones grow out from their neighbours (derived state, updated during render).
  const key = graph.nodes.map((n) => n.id).join(',')
  const [layout, setLayout] = useState<{ key: string; pos: Map<string, Point> }>(() => ({
    key,
    pos: layoutGraph(graph, 300, undefined, SPACING),
  }))
  if (layout.key !== key) {
    const kept = new Map([...layout.pos].filter(([id]) => graph.nodes.some((n) => n.id === id)))
    setLayout({ key, pos: layoutGraph(graph, 250, kept.size ? kept : undefined, SPACING) })
  }
  const pos = layout.pos

  const [view, setView] = useState<View | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const drag = useRef<{ kind: 'pan' | 'node'; id?: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null)

  const fit = (how: 'all' | 'width' = 'all') => {
    const el = wrap.current
    const pts = graph.nodes.map((n) => pos.get(n.id)).filter((p): p is Point => !!p)
    if (!el || !pts.length) return
    const minX = Math.min(...pts.map((p) => p.x)) - 110
    const maxX = Math.max(...pts.map((p) => p.x)) + 110
    const minY = Math.min(...pts.map((p) => p.y)) - 60
    const maxY = Math.max(...pts.map((p) => p.y)) + 80
    const { width, height } = el.getBoundingClientRect()
    const kw = width / (maxX - minX)
    const k = Math.min(how === 'width' ? kw : Math.min(kw, height / (maxY - minY)), 1.6)
    setView({ k, x: width / 2 - ((minX + maxX) / 2) * k, y: height / 2 - ((minY + maxY) / 2) * k })
  }
  useEffect(fit, [fitToken]) // eslint-disable-line react-hooks/exhaustive-deps

  // Toolbar buttons live outside the canvas: they talk to it with window events.
  useEffect(() => {
    const onFit = (e: Event) => fit((e as CustomEvent).detail)
    const onZoom = (e: Event) => {
      const el = wrap.current
      if (!el) return
      const { width, height } = el.getBoundingClientRect()
      setView((v) => (v ? zoomAt(v, (e as CustomEvent<number>).detail, width / 2, height / 2) : v))
    }
    window.addEventListener('mg-fit', onFit)
    window.addEventListener('mg-zoom', onZoom)
    return () => {
      window.removeEventListener('mg-fit', onFit)
      window.removeEventListener('mg-zoom', onZoom)
    }
  })

  const lit = useMemo(() => {
    const focus = hover ?? selected
    if (!focus || !graph.nodes.some((n) => n.id === focus)) return null
    const s = neighbours(graph, focus)
    s.add(focus)
    return s
  }, [graph, hover, selected])

  const onWheel = (e: React.WheelEvent) => {
    if (!view) return
    const r = wrap.current!.getBoundingClientRect()
    setView(zoomAt(view, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top))
  }
  const onPointerDown = (e: React.PointerEvent, id?: string) => {
    if (!view) return
    e.stopPropagation()
    wrap.current?.setPointerCapture(e.pointerId)
    const p = id ? pos.get(id)! : { x: view.x, y: view.y }
    drag.current = { kind: id ? 'node' : 'pan', id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, moved: false }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !view) return
    const dx = e.clientX - d.sx
    const dy = e.clientY - d.sy
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true
    if (d.kind === 'pan') setView({ ...view, x: d.ox + dx, y: d.oy + dy })
    else if (d.id && d.moved) {
      const id = d.id
      setLayout((l) => ({ ...l, pos: new Map(l.pos).set(id, { x: d.ox + dx / view.k, y: d.oy + dy / view.k }) }))
    }
  }
  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    if (d && !d.moved) onSelect(d.kind === 'node' ? d.id ?? null : null)
  }

  const grid = view ? 24 * view.k : 24
  return (
    <div
      ref={wrap}
      className="absolute inset-0 touch-none select-none cursor-grab active:cursor-grabbing"
      style={{
        backgroundImage: 'radial-gradient(circle, color-mix(in oklab, var(--muted-foreground) 35%, transparent) 1px, transparent 1.2px)',
        backgroundSize: `${grid}px ${grid}px`,
        backgroundPosition: view ? `${view.x}px ${view.y}px` : undefined,
      }}
      onWheel={onWheel}
      onPointerDown={(e) => onPointerDown(e)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {view && (
        <svg className="size-full">
          <defs>
            <filter id="mg-shadow" x="-50%" y="-50%" width="200%" height="200%">
              <feDropShadow dx="0" dy="2" stdDeviation="3" floodColor="#0f172a" floodOpacity="0.14" />
            </filter>
          </defs>
          <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
            {graph.edges.map((e) => {
              const a = pos.get(e.source)
              const b = pos.get(e.target)
              if (!a || !b) return null
              const on = !lit || (lit.has(e.source) && lit.has(e.target))
              return (
                <path
                  key={`${e.source}|${e.target}|${e.kind}`}
                  d={curve(a, b, e.source < e.target ? 1 : -1)}
                  fill="none"
                  stroke={on && lit ? '#94a3b8' : '#cbd5e1'}
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeDasharray={e.kind === 'sequence' ? '1 9' : '0.1 6'}
                  opacity={on ? 1 : 0.3}
                />
              )
            })}
            {graph.nodes.map((n) => {
              const p = pos.get(n.id)
              if (!p) return null
              const t = tone(n)
              const r = n.id === center ? R_CENTER : R
              const on = !lit || lit.has(n.id)
              const label = short(n.label)
              const labelW = label.length * 7 + 22
              const tg = toggleFor(n)
              const tx = r * 0.78 + 4
              return (
                <g
                  key={n.id}
                  transform={`translate(${p.x},${p.y})`}
                  opacity={on ? 1 : 0.3}
                  className="cursor-pointer"
                  onPointerDown={(e) => onPointerDown(e, n.id)}
                  onDoubleClick={() => onExplore(n.id)}
                  onPointerEnter={() => setHover(n.id)}
                  onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                >
                  {n.id === center && (
                    <circle r={r + 12} fill="none" stroke={t.strong} strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray="3 4" />
                  )}
                  <circle r={r + 6} fill="var(--card)" filter="url(#mg-shadow)" />
                  <circle r={r} fill={t.tint} stroke={n.id === selected ? t.strong : 'none'} strokeWidth={2} />
                  <text textAnchor="middle" dominantBaseline="central" fontSize={r * 0.62} fontWeight={600} fill={t.strong}>
                    {NODE_CODE[n.kind]}
                  </text>
                  <g transform={`translate(0, ${r + 22})`}>
                    <rect x={-labelW / 2} y={-12} width={labelW} height={24} rx={8} fill={t.tint} opacity={0.9} />
                    <text textAnchor="middle" dominantBaseline="central" fontSize={12.5} fill={t.strong}>
                      {label}
                    </text>
                  </g>
                  {tg && (
                    <g
                      transform={`translate(${tx}, ${-tx})`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation()
                        onToggle(n.id)
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <circle r={9} fill="var(--card)" stroke="#64748b" strokeWidth={1.2} />
                      <line x1={-4} x2={4} y1={0} y2={0} stroke="#475569" strokeWidth={1.4} strokeLinecap="round" />
                      {tg === 'plus' && <line x1={0} x2={0} y1={-4} y2={4} stroke="#475569" strokeWidth={1.4} strokeLinecap="round" />}
                      <title>{tg === 'plus' ? 'Show links' : 'Hide links'}</title>
                    </g>
                  )}
                  <title>{n.label}</title>
                </g>
              )
            })}
          </g>
        </svg>
      )}
    </div>
  )
}

function zoomAt(v: View, factor: number, mx: number, my: number): View {
  const k = Math.min(4, Math.max(0.15, v.k * factor))
  return { k, x: mx - ((mx - v.x) / v.k) * k, y: my - ((my - v.y) / v.k) * k }
}

/** A gentle curve from a to b, bowing to one side. */
function curve(a: Point, b: Point, side: number) {
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2
  const dx = b.x - a.x
  const dy = b.y - a.y
  const bow = 0.18 * side
  return `M ${a.x} ${a.y} Q ${mx - dy * bow} ${my + dx * bow} ${b.x} ${b.y}`
}

function Legend() {
  const chip = (t: Tone, code: string, label: string) => (
    <span key={label} className="flex items-center gap-1.5">
      <span
        className="flex size-6 items-center justify-center rounded-full text-[10px] font-semibold shadow-sm ring-2 ring-card"
        style={{ background: t.tint, color: t.strong }}
      >
        {code}
      </span>
      {label}
    </span>
  )
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-1.5rem)] space-y-1.5 rounded-lg border bg-card/95 px-3 py-2 text-[11px] text-muted-foreground shadow-sm">
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {chip(MEMORY_TONE, 'Me', 'Memory entry')}
        {chip(BRANCH_TONE, 'Br', 'Branch')}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {Object.entries(TASK_TONE).map(([s, t]) => chip(t, 'Tk', STATUS_LABEL[s]))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {Object.entries(PR_TONE).map(([s, t]) => chip(t, 'PR', `PR ${s}`))}
      </div>
    </div>
  )
}

function Details({
  node,
  graph,
  isCenter,
  onSelect,
  onExplore,
}: {
  node: GraphNode
  graph: Graph
  isCenter: boolean
  onSelect: (id: string) => void
  onExplore: (id: string) => void
}) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const linked = [...neighbours(graph, node.id)]
    .map((id) => byId.get(id)!)
    .filter(Boolean)
    .sort((a, b) => a.kind.localeCompare(b.kind) || String(b.date).localeCompare(String(a.date)))
  const t = tone(node)

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold shadow-sm ring-4 ring-card"
          style={{ background: t.tint, color: t.strong }}
        >
          {NODE_CODE[node.kind]}
        </span>
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs text-muted-foreground">
            {node.kind === 'memory' ? 'Memory entry' : node.kind === 'pr' ? 'Pull request' : node.kind === 'task' ? 'Task' : 'Branch'}
            {node.date && ` · ${node.date}`}
          </div>
          <div className="font-medium leading-snug">{node.label}</div>
        </div>
      </div>

      {!isCenter && (
        <Button variant="outline" size="sm" onClick={() => onExplore(node.id)}>
          <Crosshair className="size-3.5" />
          Explore from here
        </Button>
      )}

      {node.kind === 'memory' && node.entry?.body && (
        <div className="text-muted-foreground">
          <Markdown text={node.entry.body} />
        </div>
      )}

      {node.kind === 'task' && node.task && (
        <div className="space-y-1 text-xs text-muted-foreground">
          <div>
            <code>{node.task.id.slice(0, 8)}</code> · {STATUS_LABEL[node.task.status] ?? node.task.status} · {node.task.priority}
          </div>
          {node.task.branch && <div>Branch: {node.task.branch}</div>}
          {node.task.blockers && <div className="text-amber-600">Blocked: {node.task.blockers}</div>}
          {node.task.description && <div className="line-clamp-6 whitespace-pre-wrap pt-1">{node.task.description}</div>}
        </div>
      )}

      {node.kind === 'pr' && (
        <div className="space-y-2 text-xs text-muted-foreground">
          <div>State: {node.pr?.state ?? 'unknown (only mentioned in memory)'}</div>
          {node.pr?.url && (
            <Button variant="outline" size="sm" onClick={() => openExternal(node.pr!.url!)}>
              <ExternalLink className="size-3.5" />
              Open on GitHub
            </Button>
          )}
        </div>
      )}

      <div className="space-y-1">
        <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Linked ({linked.length})</div>
        {linked.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {linked.map((n) => {
              const lt = tone(n)
              return (
                <li key={n.id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-muted"
                    onClick={() => onSelect(n.id)}
                  >
                    <span
                      className="flex size-5 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold"
                      style={{ background: lt.tint, color: lt.strong }}
                    >
                      {NODE_CODE[n.kind]}
                    </span>
                    <span className="truncate">{n.label}</span>
                    {n.date && <span className="ml-auto shrink-0 text-muted-foreground">{n.date}</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
