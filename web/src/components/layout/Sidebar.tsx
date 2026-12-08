'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { LayoutDashboard, FolderKanban, Megaphone, NotebookPen, Bot, MessageSquare, Settings } from 'lucide-react'
import { CompanySwitcher } from '@/components/layout/CompanySwitcher'
import { cn } from '@/lib/utils'

const NAV = [
  { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/projects', icon: FolderKanban, label: 'Projects' },
  { to: '/standup', icon: Megaphone, label: 'Stand-up' },
  { to: '/notes', icon: NotebookPen, label: 'Notes' },
  { to: '/claude-code', icon: Bot, label: "Stasher's Memory" },
  { to: '/chat', icon: MessageSquare, label: 'Stasher' },
  { to: '/settings', icon: Settings, label: 'Settings' },
]

function NavLinks({ pathname }: { pathname: string | null }) {
  return NAV.map(({ to, icon: Icon, label }) => {
    const active = pathname !== null && (pathname === to || pathname.startsWith(`${to}/`))
    return (
      <Link
        key={to}
        href={to}
        className={cn(
          'flex items-center gap-2.5 px-2 py-1.5 rounded-md text-sm transition-colors',
          active
            ? 'bg-primary text-primary-foreground'
            : 'text-sidebar-foreground hover:bg-sidebar-accent',
        )}
      >
        <Icon className="size-4 shrink-0" />
        {label}
      </Link>
    )
  })
}

function ActiveNavLinks() {
  return <NavLinks pathname={usePathname()} />
}

export function Sidebar() {
  return (
    <aside className="flex flex-col w-56 border-r bg-sidebar h-screen shrink-0">
      <div className="p-3 border-b">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 mb-1">
          Workspace
        </p>
        <CompanySwitcher />
      </div>

      <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto">
        {/* Dynamic routes only know the pathname at request time; the
            fallback renders the same links without the active highlight. */}
        <Suspense fallback={<NavLinks pathname={null} />}>
          <ActiveNavLinks />
        </Suspense>
      </nav>
    </aside>
  )
}
