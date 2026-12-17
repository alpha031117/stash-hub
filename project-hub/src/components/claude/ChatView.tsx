import { Fragment, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUp,
  ChevronDown,
  FolderOpen,
  Gauge,
  Image as ImageIcon,
  ImagePlus,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react'
import { imageFiles, imageFromFile, MAX_IMAGES } from '@/lib/chatImages'
import {
  answerPermission,
  type ChatImage,
  isRunning,
  interruptChat,
  sendChatMessage,
  setChatEffort,
  setChatModel,
  setChatPermissionMode,
  useSessions,
  type ChatItem,
  type ChatState,
  type ClaudeSession,
} from '@/lib/claudeSessions'
import { Markdown } from '@/components/Markdown'
import { ToolGroup } from '@/components/claude/ToolGroup'
import { groupItems } from '@/lib/toolGroups'
import { chatTurns, isPlanTool } from '@/lib/chatPlan'
import { PlanCard, WorkingLine } from '@/components/claude/ChatProgress'
import { ContinueBar } from '@/components/claude/ContinueBar'
import { QuestionCard } from '@/components/claude/QuestionCard'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { StashHubMark } from '@/components/StashHubMark'
import { cn } from '@/lib/utils'

/** One line that says what a tool call does. */
function toolSummary(name: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : null)
  return (
    s('command') ??
    s('file_path') ??
    s('notebook_path') ??
    s('pattern') ??
    s('url') ??
    s('query') ??
    s('description') ??
    s('prompt') ??
    (Object.keys(input).length ? JSON.stringify(input) : name)
  )
}

const MODES: { value: string; label: string; hint: string }[] = [
  { value: 'manual', label: 'Ask first', hint: 'Asks before editing files or running commands' },
  { value: 'acceptEdits', label: 'Accept edits', hint: 'Edits files without asking; asks before commands' },
  { value: 'plan', label: 'Plan only', hint: 'Reads and plans; changes nothing' },
  { value: 'auto', label: 'Auto', hint: 'Decides for itself what needs asking' },
]

const MODE_LABEL: Record<string, string> = {
  default: 'Ask first',
  manual: 'Ask first',
  acceptEdits: 'Accept edits',
  plan: 'Plan only',
  auto: 'Auto',
  dontAsk: "Don't ask",
  bypassPermissions: 'Bypass permissions',
}

const EFFORT_LABEL: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}
const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)

export function ChatView({ session }: { session: ClaudeSession }) {
  const chat = useSessions((s) => s.chats[session.id])
  const [draft, setDraft] = useState('')
  const [images, setImages] = useState<ChatImage[]>([])
  const end = useRef<HTMLDivElement>(null)
  const ended = !isRunning(session)

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [chat?.items.length, chat?.streaming])

  if (!chat) return null
  const waiting = chat.items.some((i) => i.type === 'permission' && !i.decision)
  const empty = chat.items.length === 0 && !chat.streaming
  const turns = chatTurns(chat.items)

  const submit = () => {
    const text = draft.trim()
    if ((!text && !images.length) || chat.busy || ended) return
    setDraft('')
    setImages([])
    void sendChatMessage(session.id, text, images)
  }

  const composer = (
    <>
      <Composer
        session={session}
        chat={chat}
        draft={draft}
        setDraft={setDraft}
        images={images}
        setImages={setImages}
        submit={submit}
        autoFocus={empty}
      />
      <ProjectLine session={session} />
    </>
  )

  // A new chat: StashHub's welcome with the composer in the middle.
  if (empty && !ended) {
    return (
      <div className="flex h-full flex-col overflow-y-auto px-6">
        <div className="m-auto w-full max-w-3xl py-10">
          <div className="mb-8 flex flex-col items-center text-center">
            <StashHubMark />
            <h2 className="mt-5 text-2xl font-semibold tracking-tight">Claude Code</h2>
            <p className="mt-2 text-xl text-muted-foreground">
              What can <Underlined>{session.accountLabel}</Underlined> help you build
              {session.project && (
                <>
                  {' '}
                  in <Underlined>{session.project.name}</Underlined>
                </>
              )}
              ?
            </p>
          </div>
          {composer}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl space-y-3">
          {turns.map((t, ti) => {
            const live = chat.busy && ti === turns.length - 1
            // Task-list calls show as the checklist; the sentence used as its heading isn't repeated.
            const shown = t.items.filter(
              (i) => !(i.type === 'tool' && isPlanTool(i.name)) && i.key !== t.plan?.titleKey,
            )
            return (
              <Fragment key={t.key}>
                {groupItems(shown).map((b) =>
                  b.kind === 'tools' ? (
                    <ToolGroup key={b.key} tools={b.tools} active={false} sessionId={session.id} />
                  ) : (
                    <Item key={b.item.key} item={b.item} sessionId={session.id} live={!ended} />
                  ),
                )}
                {live && chat.streaming && (
                  <div className="text-sm">
                    <Markdown text={chat.streaming} />
                  </div>
                )}
                {t.plan && <PlanCard plan={t.plan} />}
                {t.done.map((i) => (
                  <Item key={i.key} item={i} sessionId={session.id} live={!ended} />
                ))}
              </Fragment>
            )
          })}
          {chat.busy && !waiting && (
            <WorkingLine
              sessionId={session.id}
              turn={turns[turns.length - 1]}
              streaming={!!chat.streaming}
              since={chat.busySince ?? null}
            />
          )}
          <div ref={end} />
        </div>
      </div>
      {ended ? (
        <ContinueBar session={session} />
      ) : (
        <div className="px-4 pb-3 pt-1">
          <div className="mx-auto max-w-3xl">{composer}</div>
        </div>
      )}
    </div>
  )
}

function Underlined({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-foreground/70 underline decoration-muted-foreground/40 decoration-1 underline-offset-[6px]">
      {children}
    </span>
  )
}

function ProjectLine({ session }: { session: ClaudeSession }) {
  return (
    <div className="mt-2 flex items-center gap-1.5 px-2 text-xs text-muted-foreground">
      <FolderOpen className="size-3.5" />
      <span className="truncate">{session.project?.name ?? 'No project'}</span>
      <span className="text-muted-foreground/60">·</span>
      <span className="truncate">as {session.accountLabel}</span>
    </div>
  )
}

/** The message box with the permission, model and effort menus beside it. */
function Composer({
  session,
  chat,
  draft,
  setDraft,
  images,
  setImages,
  submit,
  autoFocus,
}: {
  session: ClaudeSession
  chat: ChatState
  draft: string
  setDraft: (v: string) => void
  images: ChatImage[]
  setImages: React.Dispatch<React.SetStateAction<ChatImage[]>>
  submit: () => void
  autoFocus: boolean
}) {
  const id = session.id
  const picker = useRef<HTMLInputElement>(null)
  const [imageError, setImageError] = useState<string | null>(null)
  const addImages = async (files: File[]) => {
    setImageError(null)
    const room = MAX_IMAGES - images.length
    if (room <= 0) return setImageError(`Up to ${MAX_IMAGES} images per message.`)
    const read = await Promise.allSettled(files.slice(0, room).map(imageFromFile))
    const ok = read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    if (ok.length) setImages((cur) => [...cur, ...ok].slice(0, MAX_IMAGES))
    if (ok.length < read.length) setImageError("Some images couldn't be read.")
    else if (files.length > room) setImageError(`Up to ${MAX_IMAGES} images per message.`)
  }
  const modeValue = chat.permissionMode === 'default' ? 'manual' : (chat.permissionMode ?? '')
  // The option picked (an alias such as opus), else the account default.
  const picked = session.model ?? 'default'
  const current =
    chat.models.find((m) => m.value === picked) ??
    chat.models.find((m) => m.value !== 'default' && m.resolvedModel === chat.model)
  const inUse = chat.models.find((m) => m.value !== 'default' && m.resolvedModel === chat.model)
  const modelLabel = inUse?.label ?? current?.label ?? chat.model ?? 'Model'
  const efforts = current?.efforts.length ? current.efforts : ALL_EFFORTS
  const trigger =
    'flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground outline-none hover:bg-muted hover:text-foreground data-[popup-open]:bg-muted data-[disabled]:opacity-50'

  return (
    <div className="rounded-2xl border bg-background shadow-sm focus-within:border-foreground/25">
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {images.map((img, i) => (
            <div key={i} className="group relative size-16 overflow-hidden rounded-lg border bg-muted">
              <img src={img.url} alt={`Pasted image ${i + 1}`} className="size-full object-cover" />
              <button
                type="button"
                onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}
                title="Remove this image"
                className="absolute right-0.5 top-0.5 rounded-full bg-background/90 p-0.5 text-muted-foreground opacity-0 shadow-sm transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      {imageError && <p className="px-4 pt-2 text-xs text-destructive">{imageError}</p>}
      <Textarea
        value={draft}
        autoFocus={autoFocus}
        onChange={(e) => setDraft(e.target.value)}
        onPaste={(e) => {
          const files = imageFiles(e.clipboardData)
          if (!files.length) return
          // An image copied from a browser also comes with its HTML/text: keep only the image.
          e.preventDefault()
          void addImages(files)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          }
        }}
        placeholder={chat.busy ? 'Claude is working…' : 'Ask Claude Code to build, fix or explain something'}
        className="max-h-60 min-h-20 resize-none border-0 bg-transparent px-4 pt-3 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
        rows={3}
      />
      <div className="flex items-center gap-1 border-t border-dashed px-2 py-1.5">
        <button
          type="button"
          onClick={() => picker.current?.click()}
          className={trigger}
          title="Add images (or paste one into the message)"
        >
          <ImagePlus className="size-3.5" />
        </button>
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            if (files.length) void addImages(files)
          }}
        />
        <DropdownMenu>
          <DropdownMenuTrigger className={trigger} title="When Claude asks before acting">
            <ShieldCheck className="size-3.5" />
            {MODE_LABEL[chat.permissionMode ?? ''] ?? 'Permissions'}
            <ChevronDown className="size-3" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-72">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Permissions</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={modeValue}
                onValueChange={(v) => void setChatPermissionMode(id, v as string)}
              >
                {MODES.map((m) => (
                  <DropdownMenuRadioItem key={m.value} value={m.value} className="items-start">
                    <div>
                      <div>{m.label}</div>
                      <div className="text-xs text-muted-foreground">{m.hint}</div>
                    </div>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="ml-auto flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger className={trigger} disabled={!chat.models.length} title="Model">
              <Sparkles className="size-3.5" />
              {modelLabel}
              <ChevronDown className="size-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align="end"
              className="max-h-[min(28rem,var(--available-height))] w-72 overflow-y-auto"
            >
              <DropdownMenuGroup>
                <DropdownMenuLabel>Model</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={current?.value ?? picked}
                  onValueChange={(v) => void setChatModel(id, v as string)}
                >
                  {chat.models
                    .filter((m) => !m.older)
                    .map((m) => (
                      <DropdownMenuRadioItem key={m.value} value={m.value} className="items-start">
                        <div>
                          <div>{m.label}</div>
                          {m.description && <div className="text-xs text-muted-foreground">{m.description}</div>}
                        </div>
                      </DropdownMenuRadioItem>
                    ))}
                  {chat.models.some((m) => m.older) && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>Older models</DropdownMenuLabel>
                      {chat.models
                        .filter((m) => m.older)
                        .map((m) => (
                          <DropdownMenuRadioItem key={m.value} value={m.value}>
                            {m.label}
                          </DropdownMenuRadioItem>
                        ))}
                    </>
                  )}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger className={trigger} title="Effort: how hard Claude thinks">
              <Gauge className="size-3.5" />
              {chat.effort ? (EFFORT_LABEL[chat.effort] ?? chat.effort) : 'Effort'}
              <ChevronDown className="size-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="w-44">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Effort</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={chat.effort ?? ''}
                  onValueChange={(v) => void setChatEffort(id, v as string)}
                >
                  {efforts.map((e) => (
                    <DropdownMenuRadioItem key={e} value={e}>
                      {EFFORT_LABEL[e] ?? e}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          {chat.busy ? (
            <Button
              size="icon"
              variant="outline"
              className="ml-1 size-8 rounded-lg"
              onClick={() => void interruptChat(id)}
              title="Stop Claude"
            >
              <Square className="size-3.5 fill-current" />
            </Button>
          ) : (
            <Button
              size="icon"
              className="ml-1 size-8 rounded-lg"
              onClick={submit}
              disabled={!draft.trim() && !images.length}
              title="Send (Enter)"
            >
              <ArrowUp className="size-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function Item({ item, sessionId, live }: { item: ChatItem; sessionId: string; live: boolean }) {
  switch (item.type) {
    case 'user':
      return (
        <div className="flex flex-col items-end gap-1.5">
          {!!item.images?.length && (
            <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
              {item.images.map((url, i) =>
                url ? (
                  <img
                    key={i}
                    src={url}
                    alt={`Image ${i + 1}`}
                    className="max-h-40 max-w-60 rounded-xl border object-contain"
                  />
                ) : (
                  // Images aren't kept when StashHub saves the chat.
                  <span
                    key={i}
                    className="flex items-center gap-1 rounded-lg border px-2 py-1 text-xs text-muted-foreground"
                  >
                    <ImageIcon className="size-3.5" /> Image
                  </span>
                ),
              )}
            </div>
          )}
          {item.text && (
            <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm text-primary-foreground">
              {item.text}
            </div>
          )}
        </div>
      )
    case 'text':
      return (
        <div className="text-sm">
          <Markdown text={item.text} />
        </div>
      )
    case 'tool':
      return <ToolGroup tools={[item]} active={false} sessionId={sessionId} />
    case 'permission':
      // Claude's multiple-choice questions come as a permission prompt; they get their own card.
      if (item.tool === 'AskUserQuestion') return <QuestionCard item={item} sessionId={sessionId} live={live} />
      return <PermissionCard item={item} sessionId={sessionId} live={live} />
    case 'result':
      return (
        <div className={cn('text-[11px]', item.isError ? 'text-destructive' : 'text-muted-foreground')}>
          {item.isError ? `Stopped: ${item.text}` : 'Done'}
          {item.durationMs != null && ` · ${(item.durationMs / 1000).toFixed(1)} s`}
          {item.costUsd != null && item.costUsd > 0 && ` · $${item.costUsd.toFixed(4)}`}
        </div>
      )
    case 'note':
      return (
        <div
          className={cn(
            'whitespace-pre-wrap rounded-md px-3 py-1.5 text-xs',
            item.tone === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground',
          )}
        >
          {item.text}
        </div>
      )
  }
}

function PermissionCard({
  item,
  sessionId,
  live,
}: {
  item: Extract<ChatItem, { type: 'permission' }>
  sessionId: string
  live: boolean
}) {
  const [busy, setBusy] = useState(false)
  const answer = async (d: 'allow' | 'always' | 'deny') => {
    setBusy(true)
    try {
      await answerPermission(sessionId, item.requestId, d)
    } finally {
      setBusy(false)
    }
  }
  const decided = item.decision
  return (
    <div
      className={cn(
        'rounded-lg border px-3 py-2.5 text-xs',
        decided ? 'bg-muted/30' : 'border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/40',
      )}
    >
      <div className="flex items-center gap-2">
        {decided ? (
          <ShieldCheck className="size-4 text-muted-foreground" />
        ) : (
          <AlertTriangle className="size-4 text-amber-600" />
        )}
        <span className="font-medium">Claude wants to use {item.toolName}</span>
        {item.description && <span className="truncate text-muted-foreground">{item.description}</span>}
        {decided && (
          <span
            className={cn('ml-auto', decided === 'deny' ? 'text-destructive' : 'text-green-700 dark:text-green-500')}
          >
            {decided === 'deny' ? 'Denied' : decided === 'always' ? 'Allowed for this session' : 'Allowed'}
          </span>
        )}
      </div>
      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
        {clip(toolSummary(item.toolName, item.input), 2000)}
      </pre>
      {!decided && !live && <p className="mt-2 text-muted-foreground">Not answered before the session ended.</p>}
      {!decided && live && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => void answer('allow')}>
            Allow
          </Button>
          {item.suggestions.length > 0 && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer('always')}>
              Allow for this session
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer('deny')}>
            Deny
          </Button>
        </div>
      )}
    </div>
  )
}
