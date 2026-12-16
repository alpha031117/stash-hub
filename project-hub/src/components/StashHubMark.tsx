import { Layers } from 'lucide-react'
import { cn } from '@/lib/utils'

/** StashHub's mark (the app has no logo file yet: swap this for one when it does). */
export function StashHubMark({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex size-16 items-center justify-center rounded-2xl bg-foreground text-background shadow-sm',
        className,
      )}
      aria-label="StashHub"
    >
      <Layers className="size-1/2" strokeWidth={1.75} />
    </div>
  )
}
