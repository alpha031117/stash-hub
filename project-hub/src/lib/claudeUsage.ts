import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Plan usage limits per Claude account (5-hour and weekly windows).
//
// Two sources, newest wins:
// - Claude Code's own `/usage` screen, read in a hidden terminal (`ca_usage`):
//   no message is sent, so it costs nothing, and works before any chat. It
//   only runs in a folder the account already trusts (see claude_sessions.rs).
// - `rate_limit_event` messages in a chat's stream (one per reply), with every
//   window in `unifiedWindows`: `{ utilization: 0..1, resetsAt: unix seconds }`.
// A `-p` process that hasn't called the API has none (`get_usage` gives
// `rate_limits: null`) and print-mode `/usage` leaves the limits out, hence
// the terminal.

export type UsageWindow = {
  /** Share used, 0..1. */
  utilization: number | null
  /** When the window resets (ms since epoch). */
  resetsAt: number | null
  status: string | null
  /** For windows other than 5-hour / weekly, e.g. "Weekly · Fable". */
  label?: string
}

export type AccountUsage = {
  windows: Record<string, UsageWindow>
  /** When these figures were reported (ms since epoch). */
  updatedAt: number
  source: 'usage' | 'reply'
}

/** Why `/usage` couldn't be read for an account. */
export type UsageProblem = 'no-trusted-folder' | 'untrusted' | 'timeout' | 'error'

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown) => (typeof v === 'string' ? v : null)

function toWindow(v: Record<string, unknown>): UsageWindow {
  const u = num(v.utilization)
  const at = num(v.resetsAt ?? v.resets_at)
  return {
    utilization: u == null ? null : Math.min(1, Math.max(0, u)),
    resetsAt: at == null ? null : at * 1000,
    status: str(v.status),
  }
}

/** The windows in a `rate_limit_event`, or null for any other message. Pure. */
export function parseRateLimitEvent(m: Record<string, unknown>): Record<string, UsageWindow> | null {
  if (m.type !== 'rate_limit_event') return null
  const info = m.rate_limit_info as Record<string, unknown> | undefined
  if (!info) return null
  const out: Record<string, UsageWindow> = {}
  const windows = info.unifiedWindows
  if (windows && typeof windows === 'object') {
    for (const [k, v] of Object.entries(windows as Record<string, unknown>))
      if (v && typeof v === 'object') out[k] = toWindow(v as Record<string, unknown>)
  } else if (typeof info.rateLimitType === 'string') {
    out[info.rateLimitType] = toWindow(info)
  }
  return Object.keys(out).length ? out : null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** "2:20pm …" or "Dec 18, 2am …" (local time, as /usage prints it) → ms. Pure. */
export function parseResetTime(line: string, now: number): number | null {
  const hm = (h: string, m: string | undefined, ap: string) => {
    const hour = (Number(h) % 12) + (ap.toLowerCase() === 'pm' ? 12 : 0)
    return [hour, Number(m ?? 0)] as const
  }
  const md = line.match(/^\s*([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i)
  if (md) {
    const month = MONTHS.indexOf(md[1].toLowerCase())
    if (month < 0) return null
    const [h, m] = hm(md[3], md[4], md[5])
    const d = new Date(now)
    let t = new Date(d.getFullYear(), month, Number(md[2]), h, m).getTime()
    if (t < now - 2 * 86_400_000) t = new Date(d.getFullYear() + 1, month, Number(md[2]), h, m).getTime()
    return t
  }
  const tm = line.match(/^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i)
  if (tm) {
    const [h, m] = hm(tm[1], tm[2], tm[3])
    const d = new Date(now)
    let t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime()
    if (t <= now - 60_000) t += 86_400_000
    return t
  }
  return null
}

/**
 * The limits on Claude Code's `/usage` screen (as text), e.g.
 *   Current session / ███ 20% used / Resets 2:20pm (Asia/…) · 2h 42m of 5h
 *   Current week (all models) / ███ 36% used / Resets Dec 18, 2am (Asia/…) · day 6 of 7
 *   Current week (Fable) / 0% used / Resets Dec 22, 9pm (Asia/…)
 * Pure; null when there are none (e.g. an API-key account).
 */
export function parseUsageScreen(text: string, now: number): Record<string, UsageWindow> | null {
  const out: Record<string, UsageWindow> = {}
  const re =
    /Current (session|week(?: \(([^)\n]+)\))?)[^\n]*\n[^\n]*?(\d+(?:\.\d+)?)% used(?:[^\n]*\n\s*Resets ([^\n]+))?/g
  for (const m of text.matchAll(re)) {
    const session = m[1] === 'session'
    const scope = m[2]?.replace(/\s+only$/i, '').trim()
    const all = !scope || /all models/i.test(scope)
    const key = session
      ? 'five_hour'
      : all
        ? 'seven_day'
        : `seven_day_${scope.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`
    if (key in out) continue
    out[key] = {
      utilization: Math.min(1, Number(m[3]) / 100),
      resetsAt: m[4] ? parseResetTime(m[4], now) : null,
      status: null,
      ...(session || all ? {} : { label: `Weekly · ${scope}` }),
    }
  }
  return Object.keys(out).length ? out : null
}

type Store = {
  byAccount: Record<string, AccountUsage>
  /** Not saved: a `/usage` read in progress, or why the last one failed. */
  checks: Record<string, { checking: boolean; problem: UsageProblem | null }>
  record: (accountId: string, windows: Record<string, UsageWindow>, source: AccountUsage['source']) => void
}

export const useClaudeUsage = create<Store>()(
  persist(
    (set) => ({
      byAccount: {},
      checks: {},
      record: (accountId, windows, source) =>
        set((s) => ({
          byAccount: {
            ...s.byAccount,
            // /usage lists every window; a reply only the ones it reports.
            [accountId]: {
              windows: source === 'usage' ? windows : { ...s.byAccount[accountId]?.windows, ...windows },
              updatedAt: Date.now(),
              source,
            },
          },
        })),
    }),
    { name: 'stashhub-claude-usage', version: 2, partialize: (s) => ({ byAccount: s.byAccount }) },
  ),
)

const setCheck = (id: string, c: { checking: boolean; problem: UsageProblem | null }) =>
  useClaudeUsage.setState((s) => ({ checks: { ...s.checks, [id]: c } }))

const inFlight = new Set<string>()

/** Reads an account's limits from Claude Code's `/usage` screen (a few seconds; free). */
export async function refreshUsage(accountId: string, prefer?: string | null) {
  if (inFlight.has(accountId)) return
  inFlight.add(accountId)
  setCheck(accountId, { checking: true, problem: useClaudeUsage.getState().checks[accountId]?.problem ?? null })
  let problem: UsageProblem | null = null
  try {
    const r = await invoke<{ text: string | null; reason: string | null }>('ca_usage', {
      account: accountId,
      prefer: prefer || null,
    })
    const windows = r.text ? parseUsageScreen(r.text, Date.now()) : null
    if (windows) useClaudeUsage.getState().record(accountId, windows, 'usage')
    else problem = (r.reason as UsageProblem | null) ?? 'timeout'
  } catch {
    problem = 'error'
  } finally {
    inFlight.delete(accountId)
    setCheck(accountId, { checking: false, problem })
  }
}

export const isStale = (u: AccountUsage | undefined, maxAgeMs: number) => !u || Date.now() - u.updatedAt > maxAgeMs

// ------------------------------------------------------------ background check

/** Every account's limits are read this often while StashHub is open (the user's choice), chat or not. */
export const POLL_MS = 5 * 60_000
/** An account whose read timed out or failed is skipped this long, so a stuck one doesn't run every time. */
const BACKOFF_MS = 30 * 60_000
const skipUntil: Record<string, number> = {}
let polling: Promise<void> | null = null

/** Reads every account's /usage, one at a time (each starts a Claude Code process for a few seconds). */
export function refreshAllUsage(): Promise<void> {
  polling ??= (async () => {
    try {
      const ids = await invoke<string[]>('ca_ids').catch(() => [] as string[])
      for (const id of ids) {
        if ((skipUntil[id] ?? 0) > Date.now()) continue
        await refreshUsage(id)
        const p = useClaudeUsage.getState().checks[id]?.problem
        if (p === 'timeout' || p === 'error') skipUntil[id] = Date.now() + BACKOFF_MS
        else delete skipUntil[id]
      }
    } finally {
      polling = null
    }
  })()
  return polling
}

/** Starts the background check (shortly after launch, then every POLL_MS). Returns the stop function. */
export function startUsagePoller(): () => void {
  const first = setTimeout(() => void refreshAllUsage(), 10_000)
  const every = setInterval(() => void refreshAllUsage(), POLL_MS)
  return () => {
    clearTimeout(first)
    clearInterval(every)
  }
}

export const WINDOW_LABEL: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'Weekly limit',
  seven_day_opus: 'Weekly · Opus',
  seven_day_sonnet: 'Weekly · Sonnet',
}

export const windowLabel = (key: string, w?: UsageWindow) => w?.label ?? WINDOW_LABEL[key] ?? key

/** A window as of `now`: one whose reset time has passed counts as unused. */
export function windowNow(w: UsageWindow | undefined, now: number) {
  if (!w) return null
  const reset = w.resetsAt != null && w.resetsAt <= now
  return {
    left: reset ? 1 : w.utilization == null ? null : 1 - w.utilization,
    resetsAt: reset ? null : w.resetsAt,
    reset,
  }
}
