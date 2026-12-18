import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import { answerQuestion, type ChatItem } from '@/lib/claudeSessions'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

// Claude's AskUserQuestion as a card (the user's reference): a "Needs your
// input" tag, the question, lettered options with their descriptions, a
// "Something else" row to type an answer, "‹ 1 of 3 ›" for several questions,
// and Skip. A one-choice question moves on as soon as an option is picked;
// the answers go back once every question has one.

type Option = { label: string; description?: string }
type Question = { question: string; header?: string; options: Option[]; multiSelect?: boolean }
type Item = Extract<ChatItem, { type: 'permission' }>

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** The questions in an AskUserQuestion call's input, tolerating odd shapes. */
function questionsOf(input: Record<string, unknown>): Question[] {
  const list = Array.isArray(input.questions) ? input.questions : []
  return list
    .filter((q): q is Record<string, unknown> => !!q && typeof q === 'object' && typeof q.question === 'string')
    .map((q) => ({
      question: q.question as string,
      header: typeof q.header === 'string' ? q.header : undefined,
      multiSelect: !!q.multiSelect,
      options: (Array.isArray(q.options) ? q.options : [])
        .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object' && typeof o.label === 'string')
        .map((o) => ({
          label: o.label as string,
          description: typeof o.description === 'string' ? o.description : undefined,
        })),
    }))
}

/** One question's state while answering: options picked, and the typed "something else". */
type Draft = { picked: string[]; other: string; otherOn: boolean }
const emptyDraft = (): Draft => ({ picked: [], other: '', otherOn: false })

function answerOf(d: Draft): string | null {
  const parts = [...d.picked, ...(d.otherOn && d.other.trim() ? [d.other.trim()] : [])]
  return parts.length ? parts.join(', ') : null
}

export function QuestionCard({ item, sessionId, live }: { item: Item; sessionId: string; live: boolean }) {
  const questions = questionsOf(item.input)
  const [index, setIndex] = useState(0)
  const [drafts, setDrafts] = useState<Draft[]>(() => questions.map(emptyDraft))
  const [busy, setBusy] = useState(false)

  if (item.decision) return <Answered item={item} questions={questions} />
  if (!live)
    return (
      <div className="rounded-2xl border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        Claude asked {questions.length === 1 ? 'a question' : `${questions.length} questions`}, not answered before the
        session ended.
      </div>
    )
  if (!questions.length) return null

  const q = questions[index]
  const draft = drafts[index] ?? emptyDraft()
  const last = index === questions.length - 1

  const send = async (all: Draft[]) => {
    const answers: Record<string, string> = {}
    questions.forEach((x, i) => {
      const a = answerOf(all[i])
      if (a) answers[x.question] = a
    })
    setBusy(true)
    try {
      await answerQuestion(sessionId, item.requestId, answers)
    } finally {
      setBusy(false)
    }
  }

  const skip = async () => {
    setBusy(true)
    try {
      await answerQuestion(sessionId, item.requestId, null)
    } finally {
      setBusy(false)
    }
  }

  // Next unanswered question, or send when they all have an answer.
  const advance = (all: Draft[]) => {
    const next = all.findIndex((d, i) => i > index && !answerOf(d))
    const anyOpen = all.findIndex((d) => !answerOf(d))
    if (next >= 0) setIndex(next)
    else if (anyOpen >= 0) setIndex(anyOpen)
    else void send(all)
  }

  const update = (d: Draft, thenAdvance = false) => {
    const all = drafts.map((x, i) => (i === index ? d : x))
    setDrafts(all)
    if (thenAdvance) advance(all)
  }

  const pick = (label: string) => {
    if (q.multiSelect) {
      const picked = draft.picked.includes(label) ? draft.picked.filter((p) => p !== label) : [...draft.picked, label]
      update({ ...draft, picked })
    } else update({ picked: [label], other: '', otherOn: false }, true)
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2.5">
        <span className="flex size-[18px] items-center justify-center rounded-full border-2 border-amber-500/60">
          <span className="size-2 animate-pulse rounded-full bg-amber-500" />
        </span>
        <span className="rounded-full bg-amber-500/12 px-3 py-1 text-sm font-medium text-amber-700 dark:text-amber-400">
          Needs your input
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={skip}
          title="Skip: Claude goes on without an answer"
          className="ml-auto rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          Skip
        </button>
      </div>
      <div className="rounded-2xl border bg-muted/30 p-4 shadow-sm">
        <p className="mb-3 px-1 text-base font-semibold leading-snug">{q.question}</p>
        {q.multiSelect && <p className="-mt-2 mb-3 text-xs text-muted-foreground">Pick any that apply.</p>}
        <div className="space-y-1">
          {q.options.map((o, i) => {
            const on = draft.picked.includes(o.label)
            return (
              <OptionRow
                key={o.label}
                letter={LETTERS[i] ?? '•'}
                on={on}
                check={q.multiSelect}
                disabled={busy}
                onClick={() => pick(o.label)}
              >
                <span className="block text-[15px] leading-snug">{o.label}</span>
                {o.description && (
                  <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">{o.description}</span>
                )}
              </OptionRow>
            )
          })}
          <OtherRow
            letter={LETTERS[q.options.length] ?? '•'}
            draft={draft}
            disabled={busy}
            multi={!!q.multiSelect}
            onChange={(d) => update(d)}
            onSubmit={(d) => update(d, true)}
          />
        </div>
        {(questions.length > 1 || q.multiSelect) && (
          <div className="mt-3 flex items-center gap-1 text-sm">
            {questions.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => setIndex(index - 1)}
                  title="Previous question"
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                >
                  <ChevronLeft className="size-4" />
                </button>
                <span className="tabular-nums text-muted-foreground">
                  {index + 1} of {questions.length}
                </span>
                <button
                  type="button"
                  disabled={last}
                  onClick={() => setIndex(index + 1)}
                  title="Next question"
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                >
                  <ChevronRight className="size-4" />
                </button>
              </>
            )}
            <div className="ml-auto flex items-center gap-1">
              {q.multiSelect && (
                <Button size="sm" disabled={busy || !answerOf(draft)} onClick={() => advance(drafts)}>
                  {drafts.every((d, i) => i === index || answerOf(d)) ? 'Send' : 'Next'}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function OptionRow({
  letter,
  on,
  check,
  disabled,
  onClick,
  children,
}: {
  letter: string
  on: boolean
  check?: boolean
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex w-full items-start gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-muted disabled:opacity-60',
        on && 'bg-muted',
      )}
    >
      <Badge on={on} check={check}>
        {letter}
      </Badge>
      <span className="min-w-0 pt-0.5">{children}</span>
    </button>
  )
}

function Badge({ on, check, children }: { on: boolean; check?: boolean; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-lg text-sm font-medium',
        on ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground',
      )}
    >
      {on && check ? <Check className="size-3.5" /> : children}
    </span>
  )
}

/** "Something else": a row that turns into a text box. Enter answers with what was typed. */
function OtherRow({
  letter,
  draft,
  disabled,
  multi,
  onChange,
  onSubmit,
}: {
  letter: string
  draft: Draft
  disabled?: boolean
  multi: boolean
  onChange: (d: Draft) => void
  onSubmit: (d: Draft) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (draft.otherOn) input.current?.focus()
  }, [draft.otherOn])

  if (!draft.otherOn)
    return (
      <OptionRow
        letter={letter}
        on={false}
        disabled={disabled}
        onClick={() => onChange({ ...draft, otherOn: true, picked: multi ? draft.picked : [] })}
      >
        <span className="block pt-1 text-[15px] text-muted-foreground">Something else</span>
      </OptionRow>
    )
  return (
    <div className="flex items-center gap-3.5 rounded-xl bg-muted px-3 py-2.5">
      <Badge on>{letter}</Badge>
      <input
        ref={input}
        value={draft.other}
        disabled={disabled}
        onChange={(e) => onChange({ ...draft, other: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && draft.other.trim()) {
            e.preventDefault()
            onSubmit(draft)
          }
          if (e.key === 'Escape') onChange({ ...draft, otherOn: false, other: '' })
        }}
        placeholder="Type your answer, then press Enter"
        className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
      />
    </div>
  )
}

/** After answering (or skipping): the questions with what was chosen. */
function Answered({ item, questions }: { item: Item; questions: Question[] }) {
  if (item.decision === 'deny')
    return (
      <div className="rounded-2xl border bg-muted/30 px-4 py-2.5 text-sm text-muted-foreground">
        You skipped {questions.length === 1 ? 'a question' : `${questions.length} questions`} from Claude.
      </div>
    )
  return (
    <div className="space-y-2 rounded-2xl border bg-muted/30 px-4 py-3 text-sm">
      {questions.map((q) => (
        <div key={q.question}>
          <div className="text-muted-foreground">{q.question}</div>
          <div className="mt-0.5 flex items-center gap-1.5 font-medium">
            <Check className="size-3.5 text-green-700 dark:text-green-500" />
            {item.answers?.[q.question] ?? <span className="font-normal text-muted-foreground">No answer</span>}
          </div>
        </div>
      ))}
    </div>
  )
}
