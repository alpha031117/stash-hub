import { NavLink } from 'react-router-dom'
import {
  LayoutDashboard,
  FolderKanban,
  Megaphone,
  NotebookPen,
  Bot,
  MessageSquare,
  Settings,
  SquareTerminal,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react'
import { useUiStore } from '@/stores/uiStore'
import { useSidebarSlot } from '@/stores/sidebarSlot'
import { CompanySwitcher } from '@/components/layout/CompanySwitcher'
import { cn } from '@/lib/utils'

const NAV = [
  { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/projects', icon: FolderKanban, label: 'Projects' },
  { to: '/standup', icon: Megaphone, label: 'Stand-up' },
  { to: '/notes', icon: NotebookPen, label: 'Notes' },
  { to: '/claude', icon: SquareTerminal, label: 'Claude' },
  { to: '/claude-code', icon: Bot, label: "Stasher's Memory" },
  { to: '/chat', icon: MessageSquare, label: 'Stasher' },
  { to: '/settings', icon: Settings, label: 'Settings' },
]

export function Sidebar() {
  // Collapsed = icons only; the choice is kept (uiStore is persisted).
  const open = useUiStore((s) => s.sidebarOpen)
  const setOpen = useUiStore((s) => s.setSidebarOpen)
  const setSlot = useSidebarSlot((s) => s.setEl)

  return (
    <aside
      className={cn(
        'flex flex-col border-r bg-sidebar h-screen shrink-0 transition-[width] duration-150',
        open ? 'w-56' : 'w-14',
      )}
    >
      <div className={cn('border-b', open ? 'p-3' : 'px-2 py-3')}>
        {open && (
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 mb-1">Workspace</p>
        )}
        <CompanySwitcher compact={!open} />
      </div>

      <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto">
        {NAV.map(({ to, icon: Icon, label }) => (
          <NavLink
            key={to}
            to={to}
            title={open ? undefined : label}
            aria-label={label}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-2.5 px-2 py-1.5 rounded-md text-sm transition-colors',
                !open && 'justify-center',
                isActive ? 'bg-primary text-primary-foreground' : 'text-sidebar-foreground hover:bg-sidebar-accent',
              )
            }
          >
            <Icon className="size-4 shrink-0" />
            {open && <span className="truncate">{label}</span>}
          </NavLink>
        ))}
        {/* Filled by the page, e.g. the Claude page's accounts and sessions. */}
        <div ref={setSlot} />
      </nav>

      <div className="border-t p-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          title={open ? 'Collapse sidebar' : 'Expand sidebar'}
          aria-label={open ? 'Collapse sidebar' : 'Expand sidebar'}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground',
            !open && 'justify-center',
          )}
        >
          {open ? <PanelLeftClose className="size-4 shrink-0" /> : <PanelLeftOpen className="size-4 shrink-0" />}
          {open && 'Collapse'}
        </button>
      </div>
    </aside>
  )
}
