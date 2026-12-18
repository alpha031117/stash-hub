import { useState } from 'react'
import { ChevronDown, FileText, X } from 'lucide-react'
import { Markdown } from '@/components/Markdown'
import { byDay, dayLabel, daysAgo, fileName, inRange, parseEntry, type TimelineEntry } from '@/lib/memoryTimeline'
import { useProjectMemoryEntries, type PmEntry, type PmProject } from '@/hooks/useProjectMemory'
import { cn } from '@/lib/utils'

/**
 * The project's memory log as a timeline (the user's request, replacing a list
 * of cards): days as headings, each entry a dot on a line with its time, title,
 * who wrote it and what was done; decisions, next steps and files open on click.
 */
export function MemoryTimeline({ project, latest }: { project: PmProject; latest: PmEntry[] }) {
  // The whole log, so a range can reach back to the first entry; the newest
  // entries from the sheet's status show until it has loaded.
  const all = useProjectMemoryEntries(project)
  const source = all.data ? [...all.data].reverse() : latest
  const entries = source.map((e) => parseEntry(e.title, e.body))
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const shown = inRange(entries, from, to)
  const days = byDay(shown)
  const today = daysAgo(0)
  const preset = (f: string) => {
    setFrom(f)
    setTo('')
  }
  const chip = (label: string, on: boolean, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'rounded-full border px-2.5 py-0.5 text-xs',
        on ? 'border-foreground bg-foreground text-background' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
    </button>
  )
  const dateInput = 'h-7 rounded-md border bg-background px-2 text-xs'

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-lg border bg-muted/20 p-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <label className="flex items-center gap-1.5">
            From
            <input
              type="date"
              value={from}
              max={to || today}
              onChange={(e) => setFrom(e.target.value)}
              className={dateInput}
            />
          </label>
          <label className="flex items-center gap-1.5">
            to
            <input
              type="date"
              value={to}
              min={from || undefined}
              max={today}
              onChange={(e) => setTo(e.target.value)}
              className={dateInput}
            />
          </label>
          {(from || to) && (
            <button
              type="button"
              onClick={() => preset('')}
              className="flex items-center gap-1 rounded p-1 hover:bg-muted hover:text-foreground"
              title="Clear the range"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {chip('All', !from && !to, () => preset(''))}
          {chip('Today', from === today && !to, () => preset(today))}
          {chip('Last 7 days', from === daysAgo(6) && !to, () => preset(daysAgo(6)))}
          {chip('Last 30 days', from === daysAgo(29) && !to, () => preset(daysAgo(29)))}
          <span className="ml-auto text-xs text-muted-foreground">
            {shown.length === entries.length ? `${entries.length} entries` : `${shown.length} of ${entries.length}`}
          </span>
        </div>
      </div>
      {days.length === 0 && <p className="text-sm text-muted-foreground">No entries in this range.</p>}
      {days.map((d, i) => (
        <section key={`${d.date}-${i}`}>
          <h4 className="mb-2 text-xs font-semibold text-foreground">{dayLabel(d.date)}</h4>
          <ol className="relative ml-[52px] border-l border-border">
            {d.entries.map((e, j) => (
              <Entry key={`${e.time}-${e.title}-${j}`} entry={e} newest={i === 0 && j === 0} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

function Entry({ entry: e, newest }: { entry: TimelineEntry; newest: boolean }) {
  const [open, setOpen] = useState(false)
  const more = !!(e.decisions || e.next || e.files.length || e.rest)
  return (
    <li className="relative pb-4 pl-5 last:pb-1">
      {/* Time to the left of the line, dot on it. */}
      <span className="absolute -left-[52px] top-0.5 w-10 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
        {e.time}
      </span>
      <span
        className={cn(
          'absolute -left-[5px] top-1.5 size-2.5 rounded-full ring-4 ring-background',
          newest ? 'bg-primary' : 'bg-muted-foreground/40',
        )}
      />
      <button
        type="button"
        disabled={!more}
        onClick={() => setOpen(!open)}
        className="group flex w-full items-start gap-1.5 text-left disabled:cursor-default"
      >
        <span className="min-w-0 flex-1 text-sm font-medium leading-snug">{e.title}</span>
        {more && (
          <ChevronDown
            className={cn(
              'mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground',
              !open && '-rotate-90',
            )}
          />
        )}
      </button>
      {e.by && (
        <span className="mt-1 inline-block rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {e.by}
        </span>
      )}
      {e.done && (
        <p className={cn('mt-1.5 text-xs leading-relaxed text-muted-foreground', !open && 'line-clamp-3')}>{e.done}</p>
      )}
      {open && (
        <div className="mt-2 space-y-2 text-xs">
          {e.decisions && <Field label="Decisions" text={e.decisions} />}
          {e.next && <Field label="Next" text={e.next} />}
          {e.files.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {e.files.map((f) => (
                <span
                  key={f}
                  title={f}
                  className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                >
                  <FileText className="size-3" />
                  {fileName(f)}
                </span>
              ))}
            </div>
          )}
          {e.rest && <Markdown text={e.rest} />}
        </div>
      )}
    </li>
  )
}

function Field({ label, text }: { label: string; text: string }) {
  return (
    <div className="rounded-md bg-muted/40 px-2.5 py-1.5">
      <span className="font-medium text-foreground">{label}: </span>
      <span className="text-muted-foreground">{text}</span>
    </div>
  )
}
