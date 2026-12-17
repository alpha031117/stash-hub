import { useState } from 'react'
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { describeTool, groupSummary, type ToolItem } from '@/lib/toolGroups'
import { cn } from '@/lib/utils'

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)

/**
 * A run of tool calls as one line ("Ran 3 commands, used the browser twice,
 * 1 failed"), folded by default. While Claude is still working on it, only
 * the newest call shows under the line; opening it lists every call, and each
 * call opens to its input and output.
 */
export function ToolGroup({ tools, active }: { tools: ToolItem[]; active: boolean }) {
  const [open, setOpen] = useState(false)
  const failed = tools.filter((t) => t.result?.isError).length
  const running = tools.some((t) => !t.result)
  const latest = tools[tools.length - 1]
  const shown = open ? tools : active ? [latest] : []

  return (
    <div className="text-sm">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
      >
        <span>
          {groupSummary(tools)}
          {failed > 0 && <span className="text-destructive">, {failed} failed</span>}
        </span>
        {running && <Loader2 className="size-3.5 animate-spin" />}
        <ChevronDown className={cn('size-3.5 transition-transform', !open && '-rotate-90')} />
      </button>
      {shown.length > 0 && (
        <div className="mt-2 divide-y overflow-hidden rounded-xl border">
          {shown.map((t) => (
            <ToolRow key={t.key} tool={t} />
          ))}
        </div>
      )}
    </div>
  )
}

export function ToolRow({ tool }: { tool: ToolItem }) {
  const [open, setOpen] = useState(false)
  const { label, detail } = describeTool(tool.name, tool.input)
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-muted-foreground hover:bg-muted/40"
        title={tool.name}
      >
        <span className="min-w-0 truncate">
          {label}
          {detail && <span className="ml-1.5 font-medium text-foreground">{detail}</span>}
        </span>
        {!tool.result ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
        ) : (
          tool.result.isError && <span className="shrink-0 text-destructive">Failed</span>
        )}
        <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <div className="space-y-2 border-t bg-muted/20 px-3.5 py-2 text-xs">
          <div className="font-mono text-[11px] text-muted-foreground">{tool.name}</div>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px]">
            {JSON.stringify(tool.input, null, 2)}
          </pre>
          {tool.result && (
            <pre
              className={cn(
                'max-h-72 overflow-auto whitespace-pre-wrap break-all rounded bg-background p-2 font-mono text-[11px]',
                tool.result.isError && 'text-destructive',
              )}
            >
              {clip(tool.result.text || '(no output)', 20000)}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
