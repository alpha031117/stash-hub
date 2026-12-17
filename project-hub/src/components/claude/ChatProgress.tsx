import { useEffect, useState } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { ToolRow } from '@/components/claude/ToolGroup'
import { currentActivity, elapsed, isPlanTool, type Plan, type PlanStep, type Turn } from '@/lib/chatPlan'
import type { ToolItem } from '@/lib/toolGroups'
import { cn } from '@/lib/utils'

/**
 * A turn's step checklist (the user's reference): a bold heading, then each
 * step with a filled check when done, a turning ring while in progress and a
 * dashed ring while waiting.
 */
export function PlanCard({ plan }: { plan: Plan }) {
  const done = plan.steps.filter((s) => s.status === 'completed').length
  return (
    <div className="rounded-2xl border bg-card/40 px-5 py-4">
      <p className="mb-3 text-[15px] font-semibold leading-snug">
        {plan.title ?? `Working through ${plan.steps.length} steps`}
      </p>
      <ul className="space-y-2.5">
        {plan.steps.map((s) => (
          <Step key={s.id} step={s} />
        ))}
      </ul>
      {!plan.title && (
        <p className="mt-3 text-xs text-muted-foreground">
          {done} of {plan.steps.length} done
        </p>
      )}
    </div>
  )
}

function Step({ step }: { step: PlanStep }) {
  const icon =
    step.status === 'completed' ? (
      <span className="grid size-[18px] place-items-center rounded-full bg-muted-foreground/70">
        <Check className="size-3 text-background" strokeWidth={3} />
      </span>
    ) : step.status === 'in_progress' ? (
      <span className="size-[18px] animate-spin rounded-full border-2 border-foreground/80 border-t-transparent" />
    ) : (
      <span className="size-[18px] rounded-full border-2 border-dashed border-muted-foreground/50" />
    )
  return (
    <li className="flex items-start gap-3 text-sm">
      <span className="mt-px shrink-0">{icon}</span>
      <span className={cn(step.status === 'in_progress' ? 'text-foreground' : 'text-muted-foreground')}>
        {step.subject}
      </span>
    </li>
  )
}

/** Four dots that pulse in turn, Claude's colour. */
function Dots() {
  return (
    <span className="grid shrink-0 grid-cols-2 gap-[3px]" aria-hidden>
      {[0, 300, 900, 600].map((d) => (
        <span
          key={d}
          className="size-[5px] animate-pulse rounded-full bg-[#d97757]"
          style={{ animationDelay: `${d}ms` }}
        />
      ))}
    </span>
  )
}

/**
 * The line under a working turn: what Claude is doing now (the running tool,
 * else the step in progress, else writing or thinking), how long the turn has
 * run, and a chevron that lists the turn's tool calls.
 */
export function WorkingLine({
  sessionId,
  turn,
  streaming,
  since,
}: {
  sessionId: string
  turn: Turn | undefined
  streaming: boolean
  since: number | null
}) {
  const [now, setNow] = useState(() => Date.now())
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const tools = (turn?.items ?? []).filter((i): i is ToolItem => i.type === 'tool' && !isPlanTool(i.name))
  const activity = currentActivity(turn, streaming)

  return (
    <div className="text-sm">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        disabled={tools.length === 0}
        className="group flex max-w-full items-center gap-3 py-1 text-muted-foreground disabled:cursor-default"
      >
        <Dots />
        <span className="min-w-0 truncate">{activity}…</span>
        {since && <span className="shrink-0 tabular-nums">{elapsed(now - since)}</span>}
        {tools.length > 0 && (
          <ChevronRight
            className={cn('size-4 shrink-0 transition-transform group-hover:text-foreground', open && 'rotate-90')}
          />
        )}
      </button>
      {open && tools.length > 0 && (
        <div className="mt-2 divide-y overflow-hidden rounded-xl border">
          {tools.map((t) => (
            <ToolRow key={t.key} tool={t} sessionId={sessionId} />
          ))}
        </div>
      )}
    </div>
  )
}
