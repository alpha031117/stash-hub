import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import {
  ChevronRight,
  Star,
  FolderOpen,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Pencil,
  Plus,
  Radio,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react'
import {
  accountSummary,
  claudeAvailable,
  useAddClaudeAccount,
  useClaudeAccounts,
  useRemoveClaudeAccount,
  useRenameClaudeAccount,
  useSignOutClaudeAccount,
  useSetMainClaudeAccount,
  mainFirst,
  type ClaudeAccount,
} from '@/hooks/useClaudeAccounts'
import { revealFolder } from '@/hooks/useProjectMemory'
import {
  closeSession,
  isRunning,
  openSession,
  startTerminal,
  switchView,
  useSessions,
  type ClaudeSession,
  type SessionKind,
} from '@/lib/claudeSessions'
import { SHORTCUTS, usePanel, type LaunchTool } from '@/lib/claudePanel'
import { SidePanel } from '@/components/claude/panel/SidePanel'
import { ChatView } from '@/components/claude/ChatView'
import { TerminalView } from '@/components/claude/TerminalView'
import { UsageTab } from '@/components/claude/UsageTab'
import { NewSessionDialog } from '@/components/claude/NewSessionDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useUiStore } from '@/stores/uiStore'
import { useSidebarSlot } from '@/stores/sidebarSlot'

// Claude page: several Claude accounts on one machine, and Claude Code
// sessions run as any of them. A session is one conversation shown as a chat
// or as the Claude Code terminal (its header switches; Remote Control is a
// terminal option). The right panel holds workspace files, a browser and a shell.

const SELECTED_KEY = 'stashhub-claude-selected-account'
const FOLDED_KEY = 'stashhub-claude-aside-folded'

export function Claude() {
  if (!claudeAvailable) {
    return (
      <p className="text-sm text-muted-foreground">Claude sessions are only available in the StashHub desktop app.</p>
    )
  }
  return <ClaudePage />
}

function ClaudePage() {
  const accounts = useClaudeAccounts()
  const { sessions, activeId, setActive } = useSessions()
  const qc = useQueryClient()
  const [newOpen, setNewOpen] = useState<{ account: string | null } | null>(null)
  const panel = usePanel()

  // Ctrl+Alt+E / Ctrl+T / Ctrl+Shift+J open the panel's tools (before the terminal sees them).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hit = (Object.keys(SHORTCUTS) as LaunchTool[]).find((t) => SHORTCUTS[t].match(e))
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      usePanel.getState().show(hit)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const active = sessions.find((s) => s.id === activeId) ?? null

  // A finished sign-in changes the account's status.
  const signInsDone = sessions
    .filter((s) => s.signIn && s.exitCode != null)
    .map((s) => s.id)
    .join(',')
  useEffect(() => {
    if (signInsDone) void qc.invalidateQueries({ queryKey: ['claude-accounts'] })
  }, [signInsDone, qc])

  const list = mainFirst(accounts.data)
  const main = list.find((a) => a.isMain)

  // The selected account: its sessions are listed and New session runs as it.
  // Saved; starts on the main account, and follows the session that's opened.
  const [picked, setPicked] = useState(() => localStorage.getItem(SELECTED_KEY))
  const pick = (id: string) => {
    setPicked(id)
    localStorage.setItem(SELECTED_KEY, id)
  }
  const [seenActive, setSeenActive] = useState(activeId)
  if (activeId !== seenActive) {
    setSeenActive(activeId)
    if (active && active.accountId !== picked) pick(active.accountId)
  }
  const selected = list.find((a) => a.id === picked) ?? main ?? list[0] ?? null
  const shown = selected ? sessions.filter((s) => s.accountId === selected.id) : sessions
  const select = (id: string) => {
    pick(id)
    if (active?.accountId === id) return
    // Open that account's latest session, or nothing.
    setActive(sessions.findLast((s) => s.accountId === id)?.id ?? null)
  }
  const newAs = () => setNewOpen({ account: selected?.id ?? null })
  // The whole left column folds into a strip of icons (saved).
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLDED_KEY) === '1')
  const slot = useSidebarSlot((s) => s.el)
  const fold = (v: boolean) => {
    setFolded(v)
    localStorage.setItem(FOLDED_KEY, v ? '1' : '0')
  }

  return (
    <div className="-m-6 flex h-[calc(100%+3rem)] min-h-0 flex-1">
      {folded ? (
        slot &&
        createPortal(
          <SidebarSessions
            accounts={list}
            selected={selected}
            sessions={shown}
            activeId={activeId}
            onSelect={select}
            onOpen={openSession}
            onNew={newAs}
          />,
          slot,
        )
      ) : (
        <aside className="flex w-80 shrink-0 flex-col border-r">
          <div className="flex items-center justify-between px-4 pt-4 pb-2">
            <h1 className="text-lg font-semibold">Claude</h1>
            <button
              type="button"
              onClick={() => fold(true)}
              title="Collapse"
              className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <PanelLeftClose className="size-4" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-4">
            <Section
              title="Accounts"
              count={list.length}
              collapsibleKey="stashhub-claude-accounts-collapsed"
              collapsedContent={
                selected && <AccountRow account={selected} selected onSelect={() => {}} onNew={newAs} />
              }
            >
              {accounts.isLoading && <Loader2 className="mx-2 size-4 animate-spin text-muted-foreground" />}
              {accounts.isError && <p className="px-2 text-xs text-destructive">{String(accounts.error)}</p>}
              {list.map((a) => (
                <AccountRow
                  key={a.id}
                  account={a}
                  selected={a.id === selected?.id}
                  onSelect={() => select(a.id)}
                  onNew={() => setNewOpen({ account: a.id })}
                />
              ))}
              <AddAccount />
            </Section>

            <Section title={selected ? `Sessions · ${selected.label}` : 'Sessions'}>
              {shown.map((s) => (
                <SessionRow key={s.id} session={s} active={s.id === activeId} onClick={() => openSession(s.id)} />
              ))}
              {/* Runs as the selected account. */}
              <button
                type="button"
                onClick={newAs}
                className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              >
                <span className="flex size-8 items-center justify-center rounded-full border border-dashed">
                  <Plus className="size-4" />
                </span>
                <span className="min-w-0 text-left">
                  New session
                  {selected && <span className="block truncate text-xs">as {selected.label}</span>}
                </span>
              </button>
            </Section>
          </div>
        </aside>
      )}

      <section className="flex flex-1 min-w-0 min-h-0">
        <div className="flex min-w-0 flex-1 flex-col">
          <SessionHeader session={active} onUnfold={folded ? () => fold(false) : undefined} />
          <div className="relative flex-1 min-h-0">
            {active && !active.signIn && (
              <UsageTab
                accountId={active.accountId}
                accountLabel={active.accountLabel}
                prefer={active.project?.local_path ?? null}
                others={list.map((a) => ({ id: a.id, label: a.label }))}
              />
            )}
            {active ? (
              active.kind === 'terminal' ? (
                <TerminalView key={active.id} session={active} />
              ) : (
                <ChatView key={active.id} session={active} />
              )
            ) : (
              <EmptyState accounts={list} account={selected} onNew={newAs} />
            )}
          </div>
        </div>
        {panel.open && (
          <>
            <Splitter />
            <div className="shrink-0 border-l" style={{ width: panel.width }}>
              <SidePanel session={active} />
            </div>
          </>
        )}
      </section>

      <NewSessionDialog
        open={!!newOpen}
        onOpenChange={(o) => !o && setNewOpen(null)}
        accounts={list}
        initialAccount={newOpen?.account}
      />
    </div>
  )
}

function Section({
  title,
  count,
  collapsibleKey,
  collapsedContent,
  children,
}: {
  title: string
  count?: number
  /** Shown instead of the children while collapsed. */
  collapsedContent?: React.ReactNode
  /** Makes the section collapsible, remembering the choice under this localStorage key. */
  collapsibleKey?: string
  children: React.ReactNode
}) {
  const [collapsed, setCollapsed] = useState(() => !!collapsibleKey && localStorage.getItem(collapsibleKey) === '1')
  const label = 'flex items-center gap-1 px-2 text-xs font-medium uppercase tracking-wide text-muted-foreground'
  if (!collapsibleKey) {
    return (
      <div className="mt-3 space-y-1">
        <div className={label}>{title}</div>
        {children}
      </div>
    )
  }
  const toggle = () => {
    setCollapsed(!collapsed)
    localStorage.setItem(collapsibleKey, collapsed ? '0' : '1')
  }
  return (
    <div className="mt-3 space-y-1">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!collapsed}
        className={cn(label, 'w-full rounded py-0.5 hover:text-foreground')}
      >
        <ChevronRight className={cn('size-3.5 transition-transform', !collapsed && 'rotate-90')} />
        {title}
        {collapsed && count != null && <span className="normal-case tracking-normal">({count})</span>}
      </button>
      {collapsed ? collapsedContent : children}
    </div>
  )
}

function initials(label: string) {
  return label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
}

/**
 * The Claude column folded: its accounts (click to select), that account's
 * sessions and New session, shown in the app sidebar under the menu (the
 * user's choice: one column, not two). Icons when the sidebar is narrow.
 */
function SidebarSessions({
  accounts,
  selected,
  sessions,
  activeId,
  onSelect,
  onOpen,
  onNew,
}: {
  accounts: ClaudeAccount[]
  selected: ClaudeAccount | null
  sessions: ClaudeSession[]
  activeId: string | null
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  onNew: () => void
}) {
  const wide = useUiStore((s) => s.sidebarOpen)
  const row = cn('flex w-full items-center gap-2.5 rounded-md text-sm', wide ? 'px-2 py-1' : 'h-10 justify-center')
  return (
    <div className="mt-2 space-y-0.5 border-t pt-2">
      {wide && <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Claude</p>}
      {accounts.map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={() => onSelect(a.id)}
          title={wide ? undefined : `${a.label}${a.status?.email ? ` · ${a.status.email}` : ''}`}
          className={cn(row, a.id === selected?.id ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/60')}
        >
          <Avatar account={a} />
          {wide && <span className="truncate">{a.label}</span>}
        </button>
      ))}
      <div className="mx-auto my-1 w-8 border-t" />
      {sessions.map((s) => {
        const Icon = s.remote ? Radio : s.kind === 'terminal' ? SquareTerminal : MessageSquare
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => onOpen(s.id)}
            title={wide ? undefined : `${s.title} · ${s.kind === 'chat' ? 'Chat' : 'Terminal'}`}
            className={cn(
              row,
              'relative text-muted-foreground hover:text-foreground',
              s.id === activeId ? 'bg-sidebar-accent text-foreground' : 'hover:bg-sidebar-accent/60',
            )}
          >
            <span className="flex size-8 shrink-0 items-center justify-center">
              <Icon className="size-4" />
            </span>
            {wide && <span className="min-w-0 flex-1 truncate text-left">{s.title}</span>}
            {isRunning(s) && (
              <span className={cn('size-1.5 rounded-full bg-green-500', !wide && 'absolute right-1.5 top-2')} />
            )}
          </button>
        )
      })}
      <button
        type="button"
        onClick={onNew}
        title={selected ? `New session as ${selected.label}` : 'New session'}
        className={cn(row, 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground')}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed">
          <Plus className="size-4" />
        </span>
        {wide && <span className="truncate">New session</span>}
      </button>
    </div>
  )
}

function Avatar({ account: a }: { account: ClaudeAccount }) {
  const loggedIn = !!a.status?.loggedIn
  return (
    <span
      className={cn(
        'relative flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
        loggedIn ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
      )}
    >
      {initials(a.label) || '?'}
      <span
        className={cn(
          'absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-background',
          a.error ? 'bg-destructive' : loggedIn ? 'bg-green-500' : 'bg-slate-300',
        )}
      />
    </span>
  )
}

function AccountRow({
  account: a,
  selected,
  onSelect,
  onNew,
}: {
  account: ClaudeAccount
  selected: boolean
  onSelect: () => void
  onNew: () => void
}) {
  const signOut = useSignOutClaudeAccount()
  const remove = useRemoveClaudeAccount()
  const setMain = useSetMainClaudeAccount()
  const [renaming, setRenaming] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const loggedIn = !!a.status?.loggedIn

  const signIn = () =>
    startTerminal({
      accountId: a.id,
      accountLabel: a.label,
      project: null,
      title: `Sign in: ${a.label}`,
      args: ['auth', 'login'],
      signIn: true,
    }).catch((e) => setMessage(String(e)))

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      title={selected ? undefined : `Show ${a.label}'s sessions`}
      // Buttons and menus inside the row keep their own clicks.
      onClick={(e) => !(e.target as HTMLElement).closest('button, [role=menu], [role=dialog]') && onSelect()}
      onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && onSelect()}
      className={cn('group cursor-pointer rounded-md px-2 py-1.5', selected ? 'bg-muted' : 'hover:bg-muted/60')}
    >
      <div className="flex items-center gap-2.5">
        <Avatar account={a} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <span className="truncate">{a.label}</span>
            {a.isMain && (
              <span className="rounded bg-muted px-1 text-[10px] font-normal text-muted-foreground">main</span>
            )}
          </div>
          <div
            className={cn('truncate text-xs', a.error ? 'text-destructive' : 'text-muted-foreground')}
            title={accountSummary(a)}
          >
            {accountSummary(a)}
          </div>
        </div>
        {!loggedIn && !a.error && (
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => void signIn()}>
            <LogIn className="size-3.5" /> Sign in
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger className="rounded p-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground">
            <MoreHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {loggedIn ? (
              <>
                <DropdownMenuItem onClick={onNew}>
                  <Plus className="size-4" /> New session
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() =>
                    signOut.mutate(a.id, {
                      onError: (e) => setMessage(String(e)),
                    })
                  }
                >
                  <LogOut className="size-4" /> Sign out
                </DropdownMenuItem>
              </>
            ) : (
              <DropdownMenuItem onClick={() => void signIn()}>
                <LogIn className="size-4" /> Sign in
              </DropdownMenuItem>
            )}
            {!a.isMain && (
              <DropdownMenuItem onClick={() => setMain.mutate(a.id, { onError: (e) => setMessage(String(e)) })}>
                <Star className="size-4" /> Set as main account
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => setRenaming(true)}>
              <Pencil className="size-4" /> Rename
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void revealFolder(a.configDir).catch((e) => setMessage(String(e)))}>
              <FolderOpen className="size-4" /> Open config folder
            </DropdownMenuItem>
            {!a.usesDefaultConfig && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-destructive"
                  onClick={() =>
                    remove.mutate(a.id, {
                      onSuccess: (dir) => setMessage(`Removed from StashHub. Its sign-in and history stay in ${dir}.`),
                      onError: (e) => setMessage(String(e)),
                    })
                  }
                >
                  <Trash2 className="size-4" /> Remove from StashHub
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {message && (
        <div className="mt-1 flex items-start gap-1 pl-10 text-xs text-muted-foreground">
          <span className="flex-1">{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="hover:text-foreground">
            <X className="size-3" />
          </button>
        </div>
      )}
      <RenameDialog account={a} open={renaming} onOpenChange={setRenaming} />
    </div>
  )
}

function RenameDialog({
  account,
  open,
  onOpenChange,
}: {
  account: ClaudeAccount
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        {open && <RenameForm account={account} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function RenameForm({ account, onDone }: { account: ClaudeAccount; onDone: () => void }) {
  const rename = useRenameClaudeAccount()
  const [label, setLabel] = useState(account.label)
  return (
    <>
      <DialogHeader>
        <DialogTitle>Rename account</DialogTitle>
      </DialogHeader>
      <Input value={label} onChange={(e) => setLabel(e.target.value)} autoFocus />
      {rename.error && <p className="text-sm text-destructive">{String(rename.error)}</p>}
      <DialogFooter>
        <Button
          onClick={() => rename.mutate({ id: account.id, label }, { onSuccess: onDone })}
          disabled={!label.trim() || rename.isPending}
        >
          Save
        </Button>
      </DialogFooter>
    </>
  )
}

function AddAccount() {
  const add = useAddClaudeAccount()
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = () => {
    setError(null)
    add.mutate(label, {
      onSuccess: async (a) => {
        setOpen(false)
        setLabel('')
        try {
          await startTerminal({
            accountId: a.id,
            accountLabel: a.label,
            project: null,
            title: `Sign in: ${a.label}`,
            args: ['auth', 'login'],
            signIn: true,
          })
        } catch (e) {
          setError(String(e))
        }
      },
      onError: (e) => setError(String(e)),
    })
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted/60 hover:text-foreground"
      >
        <span className="flex size-8 items-center justify-center rounded-full border border-dashed">
          <Plus className="size-4" />
        </span>
        Add account
      </button>
      {error && !open && <p className="px-2 text-xs text-destructive">{error}</p>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add a Claude account</DialogTitle>
            <DialogDescription>
              StashHub gives the account its own Claude Code folder, with the stash skill so it shares project memory,
              then opens a terminal to sign in. Your password stays with Claude: the sign-in happens in your browser.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && label.trim() && submit()}
            placeholder="Name, e.g. Work or Personal"
            autoFocus
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={!label.trim() || add.isPending}>
              {add.isPending && <Loader2 className="size-4 animate-spin" />}
              Add and sign in
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function SessionRow({ session: s, active, onClick }: { session: ClaudeSession; active: boolean; onClick: () => void }) {
  const Icon = s.remote ? Radio : s.kind === 'terminal' ? SquareTerminal : MessageSquare
  const running = isRunning(s)
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
      className={cn(
        'group flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5',
        active ? 'bg-muted' : 'hover:bg-muted/60',
      )}
    >
      <Icon className={cn('size-4 shrink-0', s.remote ? 'text-green-600' : 'text-muted-foreground')} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{s.title}</div>
        <div className="truncate text-xs text-muted-foreground">
          {s.accountLabel} · {s.kind === 'chat' ? 'Chat' : s.signIn ? 'Sign-in' : 'Terminal'}
          {s.restored ? ' · saved' : !running && ' · ended'}
        </div>
      </div>
      <span className={cn('size-2 shrink-0 rounded-full', running ? 'bg-green-500' : 'bg-slate-300')} />
      <button
        type="button"
        title={running ? 'Stop and close' : 'Close'}
        className="rounded p-0.5 text-muted-foreground opacity-0 hover:bg-background hover:text-foreground group-hover:opacity-100"
        onClick={(e) => {
          e.stopPropagation()
          void closeSession(s.id)
        }}
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}

function EmptyState({
  accounts,
  account,
  onNew,
}: {
  accounts: ClaudeAccount[]
  account: ClaudeAccount | null
  onNew: () => void
}) {
  const ready = accounts.some((a) => a.status?.loggedIn)
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="max-w-md space-y-4 text-center">
        <div className="text-lg font-semibold">Claude Code, any account</div>
        <p className="text-sm text-muted-foreground">
          Sign in to as many Claude accounts as you use, then start Claude Code as any of them. Each session is a chat
          you can switch to the full terminal (with Remote Control, to carry on from claude.ai or your phone). In a
          StashHub project, every account loads the same project memory.
        </p>
        {ready ? (
          <div className="flex justify-center gap-2">
            <Button onClick={onNew}>
              <Plus className="size-4" /> New session{account && ` as ${account.label}`}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Sign in an account from the list on the left to begin.</p>
        )}
      </div>
    </div>
  )
}

/** Drag to resize the right panel. */
function Splitter() {
  const setWidth = usePanel((p) => p.setWidth)
  const dragging = useRef(false)
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-primary/20 active:bg-primary/30"
      onPointerDown={(e) => {
        dragging.current = true
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!dragging.current) return
        const max = Math.max(360, window.innerWidth * 0.7)
        setWidth(Math.round(Math.min(max, Math.max(320, window.innerWidth - e.clientX))))
      }}
      onPointerUp={(e) => {
        dragging.current = false
        e.currentTarget.releasePointerCapture(e.pointerId)
      }}
    />
  )
}

/** Chat ⇄ terminal switch, Remote Control and the panel toggle for the open session. */
function SessionHeader({ session, onUnfold }: { session: ClaudeSession | null; onUnfold?: () => void }) {
  const panel = usePanel()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const go = async (to: SessionKind, opts?: { remote?: string | null }) => {
    if (!session) return
    setBusy(opts && 'remote' in opts ? 'remote' : to)
    setError(null)
    try {
      await switchView(session.id, to, opts)
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err))
    } finally {
      setBusy(null)
    }
  }

  const live = session ? isRunning(session) : false
  const tab = (kind: SessionKind, Icon: typeof MessageSquare, label: string) => {
    const on = session?.kind === kind
    return (
      <button
        type="button"
        disabled={!!busy || (on && live)}
        onClick={() => void go(kind)}
        className={cn(
          'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors',
          on ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
        )}
        title={on ? undefined : `Show this conversation as ${label.toLowerCase()}`}
      >
        {busy === kind ? <Loader2 className="size-3.5 animate-spin" /> : <Icon className="size-3.5" />}
        {label}
      </button>
    )
  }

  return (
    <div className="flex h-11 shrink-0 items-center gap-3 border-b px-3">
      {onUnfold && (
        <button
          type="button"
          onClick={onUnfold}
          title="Show the Claude column"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <PanelLeftOpen className="size-4" />
        </button>
      )}
      {session && !session.signIn && (
        <div className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
          {tab('chat', MessageSquare, 'Chat')}
          {tab('terminal', SquareTerminal, 'Terminal')}
        </div>
      )}
      {session && (
        <div className="min-w-0 truncate text-sm">
          <span className="font-medium">{session.title}</span>
          <span className="text-muted-foreground"> · {session.accountLabel}</span>
        </div>
      )}
      {error && <span className="truncate text-xs text-destructive">{error}</span>}
      <div className="ml-auto flex items-center gap-1">
        {session?.kind === 'terminal' && !session.signIn && (
          <Button
            size="sm"
            variant={session.remote ? 'secondary' : 'ghost'}
            disabled={!!busy}
            onClick={() => void go('terminal', { remote: session.remote ? null : session.title })}
            title={
              session.remote
                ? 'Turn Remote Control off (restarts the terminal)'
                : 'Continue this session from claude.ai/code or the Claude app (restarts the terminal)'
            }
          >
            {busy === 'remote' ? <Loader2 className="size-3.5 animate-spin" /> : <Radio className="size-3.5" />}
            {session.remote ? 'Remote Control on' : 'Remote Control'}
          </Button>
        )}
        <button
          type="button"
          onClick={() => panel.setOpen(!panel.open)}
          title={panel.open ? 'Hide the side panel' : 'Show the side panel: files, browser, terminal'}
          className={cn(
            'rounded-md p-1.5 hover:bg-muted',
            panel.open ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <PanelRight className="size-4" />
        </button>
      </div>
    </div>
  )
}
