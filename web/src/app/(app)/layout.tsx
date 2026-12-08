import { Suspense } from 'react'
import { Loader2 } from 'lucide-react'
import { AppLayout } from '@/components/layout/AppLayout'
import { AddToMavisDialog } from '@/components/AddToMavisDialog'

// Signed-in area. proxy.ts already redirects signed-out visitors to /login.
// Pages load their data client-side (React Query → /api), so the prerendered
// shell is just the sidebar; page content streams in at request time.
export default function SignedInLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AppLayout>
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
            </div>
          }
        >
          {children}
        </Suspense>
      </AppLayout>
      {/* Always listening for stash-rag unregistered_edit events, on every route */}
      <Suspense>
        <AddToMavisDialog />
      </Suspense>
    </>
  )
}
