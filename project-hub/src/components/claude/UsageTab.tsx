import { useEffect, useRef, useState } from 'react'
import { Gauge, RotateCw } from 'lucide-react'
import {
  isStale,
  refreshUsage,
  useClaudeUsage,
  windowLabel,
  windowNow,
  type UsageProblem,
  type UsageWindow,
} from '@/lib/claudeUsage'
import { cn } from '@/lib/utils'

// A dark pill on the right edge of a session: two rings show what's left of the
// 5-hour and weekly limits; hovering it widens it to show the figures and when
// each one resets, plus the other accounts' last known figures.

const MAIN = ['five_hour', 'seven_day']

function useNow(every: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(t)
  }, [every])
  return now
}

const pct = (left: number | null) => (left == null ? '–' : `${Math.round(left * 100)}%`)

function until(ms: number, now: number) {
  const min = Math.max(0, Math.round((ms - now) / 60000))
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} h ${min % 60} min`
  const d = Math.floor(h / 24)
  return `${d} d ${h % 24} h`
}

function resetTime(ms: number, now: number) {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const sameDay = new Date(now).toDateString() === d.toDateString()
  return sameDay ? time : `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`
}

function ago(ms: number, now: number) {
  const min = Math.round((now - ms) / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`
}

function tone(left: number | null) {
  if (left == null) return 'text-neutral-500'
  if (left <= 0.1) return 'text-red-400'
  if (left <= 0.25) return 'text-amber-400'
  return 'text-emerald-400'
}

/** Bar colour for what's left (same thresholds as `tone`). */
function fill(left: number) {
  if (left <= 0.1) return 'bg-red-400'
  if (left <= 0.25) return 'bg-amber-400'
  return 'bg-emerald-400'
}

function MiniBar({ label, left }: { label: string; left: number | null }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5" title={`${label}: ${pct(left)} left`}>
      <span className="text-[10px] text-white/45">{label}</span>
      <div className="h-1.5 w-14 overflow-hidden rounded-full bg-white/15">
        {left != null && (
          <div className={cn('h-full rounded-full', fill(left))} style={{ width: `${Math.round(left * 100)}%` }} />
        )}
      </div>
    </div>
  )
}

function Ring({ left, label }: { left: number | null; label: string }) {
  const r = 12
  const c = 2 * Math.PI * r
  return (
    <div className="relative size-7 shrink-0">
      <svg viewBox="0 0 28 28" className="size-7 -rotate-90">
        <circle cx="14" cy="14" r={r} fill="none" stroke="currentColor" strokeWidth="2.5" className="text-white/15" />
        {left != null && (
          <circle
            cx="14"
            cy="14"
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - left)}
            className={tone(left)}
          />
        )}
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-[8px] font-semibold text-white/80">
        {label}
      </span>
    </div>
  )
}

function WindowRow({ id, w, now }: { id: string; w: UsageWindow | undefined; now: number }) {
  const s = windowNow(w, now)
  const left = s?.left ?? null
  return (
    <div className="flex items-center gap-3">
      <Ring left={left} label={id === 'five_hour' ? '5h' : id === 'seven_day' ? '7d' : '•'} />
      <div className="min-w-0 whitespace-nowrap">
        <div className="text-xs text-white/60">{windowLabel(id, w)}</div>
        <div className="text-sm">
          <span className={cn('font-semibold', tone(left))}>{pct(left)}</span>
          <span className="text-white/80"> left</span>
        </div>
        <div className="text-[11px] text-white/50">
          {!s
            ? 'Not known yet'
            : s.reset
              ? 'Reset since last seen'
              : s.resetsAt
                ? `Resets ${resetTime(s.resetsAt, now)} · in ${until(s.resetsAt, now)}`
                : ''}
        </div>
      </div>
    </div>
  )
}

const PROBLEM: Record<UsageProblem, string> = {
  'no-trusted-folder':
    "This account hasn't trusted any folder yet, so Claude Code's /usage can't be read for it. Open a terminal for it in one of your projects and choose Yes when Claude asks; until then, figures come from chat replies.",
  untrusted: "The project folder isn't trusted by this account yet, so /usage couldn't be read there.",
  timeout: "Claude Code's /usage didn't answer in time.",
  error: "Couldn't run Claude Code's /usage.",
}

/** Re-read on open when older than this, and on hover when older than a minute. */
const FRESH_MS = 5 * 60_000

/**
 * Where the pill sits in the window: its centre as fractions of the window
 * (saved; drag it anywhere). Until it's first dragged it sits at the right edge
 * of the session, half way down. It opens towards the middle of the window:
 * right or left, down or up, whichever side has room.
 */
const POS_KEY = 'stashhub-usage-tab-pos'
type Pos = { cx: number; cy: number; h: number }
const PILL_W = 44

function savedPos(): Pos | null {
  try {
    const p = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as Pos | null
    return p && p.cx > 0 && p.cx < 1 && p.cy > 0 && p.cy < 1 && p.h > 0 ? p : null
  } catch {
    return null
  }
}

function useDragPos() {
  const [pos, setPos] = useState<Pos | null>(savedPos)
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ x: number; y: number; dx: number; dy: number; h: number; moved: boolean } | null>(null)

  const style: React.CSSProperties = !pos
    ? { position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)' }
    : {
        position: 'fixed',
        ...(pos.cx <= 0.5
          ? { left: `calc(${pos.cx * 100}vw - ${PILL_W / 2}px)` }
          : { right: `calc(${(1 - pos.cx) * 100}vw - ${PILL_W / 2}px)` }),
        ...(pos.cy <= 0.5
          ? { top: `calc(${pos.cy * 100}vh - ${pos.h / 2}px)` }
          : { bottom: `calc(${(1 - pos.cy) * 100}vh - ${pos.h / 2}px)` }),
      }

  return {
    style,
    dragging,
    handlers: {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        // The refresh button stays a button.
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
        const r = e.currentTarget.getBoundingClientRect()
        // Grab offset from the pill's centre (the collapsed pill: 44 px wide).
        drag.current = {
          x: e.clientX,
          y: e.clientY,
          dx: e.clientX - (pos && pos.cx <= 0.5 ? r.left + PILL_W / 2 : r.right - PILL_W / 2),
          dy: 0,
          h: 0,
          moved: false,
        }
        e.currentTarget.setPointerCapture(e.pointerId)
      },
      onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
        const d = drag.current
        if (!d) return
        if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return
        if (!d.moved) {
          d.moved = true
          setDragging(true)
          return // the next move measures the pill once it has collapsed
        }
        const r = e.currentTarget.getBoundingClientRect()
        if (!d.h) {
          d.h = r.height
          d.dy = e.clientY - (r.top + r.height / 2)
        }
        const W = window.innerWidth
        const H = window.innerHeight
        const cx = Math.min(W - PILL_W / 2 - 8, Math.max(PILL_W / 2 + 8, e.clientX - d.dx))
        const cy = Math.min(H - d.h / 2 - 8, Math.max(d.h / 2 + 8, e.clientY - d.dy))
        setPos({ cx: cx / W, cy: cy / H, h: d.h })
      },
      onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
        const d = drag.current
        drag.current = null
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
        if (!d?.moved) return
        setDragging(false)
        // Drop focus so the pill doesn't stay open after a drag.
        e.currentTarget.blur()
        setPos((p) => {
          if (p) localStorage.setItem(POS_KEY, JSON.stringify(p))
          return p
        })
      },
    },
  }
}

export function UsageTab({
  accountId,
  accountLabel,
  prefer,
  others,
}: {
  accountId: string
  accountLabel: string
  /** The session's project folder: where to run /usage if the account trusts it. */
  prefer: string | null
  /** Other accounts, to list their figures. */
  others: { id: string; label: string }[]
}) {
  const byAccount = useClaudeUsage((s) => s.byAccount)
  const check = useClaudeUsage((s) => s.checks[accountId])
  const now = useNow(30_000)

  useEffect(() => {
    if (isStale(useClaudeUsage.getState().byAccount[accountId], FRESH_MS)) void refreshUsage(accountId, prefer)
  }, [accountId, prefer])

  const onOpen = () => {
    if (isStale(useClaudeUsage.getState().byAccount[accountId], 60_000)) void refreshUsage(accountId, prefer)
  }
  const { style, dragging, handlers } = useDragPos()
  const mine = byAccount[accountId]
  const extra = Object.keys(mine?.windows ?? {}).filter((k) => !MAIN.includes(k))
  // Shown only when open; a pill being dragged keeps its own size.
  const reveal = dragging ? 'hidden' : 'hidden group-hover:block group-focus-within:block'
  const rest = others.filter((o) => o.id !== accountId)

  return (
    <div
      className={cn('group z-40 touch-none select-none', dragging ? 'cursor-grabbing' : 'cursor-grab')}
      style={style}
      {...handlers}
      title="Drag to move"
      tabIndex={0}
      onMouseEnter={onOpen}
      onFocus={onOpen}
      aria-label={`Usage limits for ${accountLabel}`}
    >
      <div
        className={cn(
          'w-11 overflow-hidden rounded-[22px] bg-neutral-900 py-3 pl-2 text-white shadow-lg transition-[width] duration-200',
          // Stays a pill while being dragged.
          !dragging && 'group-hover:w-80 group-focus-within:w-80',
        )}
      >
        <div className="flex items-center gap-3 pb-3">
          <span className="flex size-7 shrink-0 items-center justify-center">
            <Gauge className="size-4 text-white/80" />
          </span>
          <div className="min-w-0 flex-1 truncate whitespace-nowrap text-sm font-medium">
            Usage <span className="font-normal text-white/50">· {accountLabel}</span>
          </div>
          <button
            type="button"
            onClick={() => void refreshUsage(accountId, prefer)}
            disabled={check?.checking}
            title="Check now"
            className="mr-3 rounded-md p-1 text-white/50 hover:bg-white/10 hover:text-white disabled:opacity-60"
          >
            <RotateCw className={cn('size-3.5', check?.checking && 'animate-spin')} />
          </button>
        </div>
        <div className="space-y-3">
          {MAIN.map((k) => (
            <WindowRow key={k} id={k} w={mine?.windows[k]} now={now} />
          ))}
          {extra.map((k) => (
            <div key={k} className={reveal}>
              <WindowRow id={k} w={mine?.windows[k]} now={now} />
            </div>
          ))}
        </div>
        <div className={cn(reveal, 'w-72 pr-3 pt-3 text-[11px] leading-snug text-white/45')}>
          {check?.checking && !mine
            ? 'Checking Claude Code’s /usage…'
            : mine
              ? `Updated ${ago(mine.updatedAt, now)}`
              : 'Not known yet.'}
          {check?.problem && !check.checking && (
            <span className="mt-1 block text-amber-300/80">{PROBLEM[check.problem]}</span>
          )}
        </div>
        {rest.length > 0 && (
          <div className={cn(reveal, 'mt-3 w-72 space-y-2 border-t border-white/10 pr-3 pt-2')}>
            <div className="text-[11px] text-white/45">Other accounts</div>
            {rest.map((o) => {
              const u = byAccount[o.id]
              const five = windowNow(u?.windows.five_hour, now)
              const week = windowNow(u?.windows.seven_day, now)
              return (
                <div key={o.id} className="flex items-center gap-3 text-xs">
                  <span className="min-w-0 flex-1 truncate text-white/80">{o.label}</span>
                  <MiniBar label="5h" left={five?.left ?? null} />
                  <MiniBar label="Week" left={week?.left ?? null} />
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
