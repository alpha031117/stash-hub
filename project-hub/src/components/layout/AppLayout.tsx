import { useEffect, type ReactNode } from 'react'
import { claudeAvailable } from '@/hooks/useClaudeAccounts'
import { startSessionSync } from '@/lib/claudeSessionSync'
import { Sidebar } from '@/components/layout/Sidebar'

type Props = {
  children: ReactNode
}

export function AppLayout({ children }: Props) {
  // Signed in from here on: keep the Claude sessions list in Supabase.
  useEffect(() => (claudeAvailable ? startSessionSync() : undefined), [])
  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <Sidebar />
      <main className="flex-1 overflow-y-auto p-6 flex flex-col">{children}</main>
    </div>
  )
}
