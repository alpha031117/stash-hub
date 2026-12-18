import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ArrowLeft, ArrowRight, ExternalLink, Globe, Loader2, RotateCw } from 'lucide-react'
import { openExternal } from '@/lib/github'
import { toUrl, usePanel } from '@/lib/claudePanel'

// The built-in browser: a native child webview (browser.rs) kept over the
// placeholder below. A native webview is drawn above the page, so it's hidden
// whenever the panel isn't showing it or a dialog is open.

/** The webview exists (it outlives this component, e.g. across pages). */
let created = false

const DIALOGS = '[role="dialog"],[role="alertdialog"]'
function subscribeDialogs(cb: () => void) {
  const mo = new MutationObserver(cb)
  mo.observe(document.body, { childList: true, subtree: true })
  return () => mo.disconnect()
}
const useDialogOpen = () => useSyncExternalStore(subscribeDialogs, () => !!document.querySelector(DIALOGS))

type Bounds = { x: number; y: number; width: number; height: number }

export function BrowserPanel() {
  const { url, setUrl } = usePanel()
  const [address, setAddress] = useState(url)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const dialogOpen = useDialogOpen()
  const showing = !!url && !dialogOpen

  const bounds = (): Bounds | null => {
    const r = host.current?.getBoundingClientRect()
    return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null
  }

  const open = (target: string) => {
    const b = bounds()
    if (!target || !b) return
    invoke('browser_open', { url: target, bounds: b })
      .then(() => {
        created = true
      })
      .catch((e) => setError(String(e)))
  }

  // The address bar follows the page.
  useEffect(() => {
    const un = listen<{ url: string; loading: boolean }>('browser-nav', (e) => {
      setLoading(e.payload.loading)
      if (!e.payload.loading) {
        setAddress(e.payload.url)
        setUrl(e.payload.url)
      }
    })
    return () => void un.then((f) => f())
  }, [setUrl])

  // Show it over the placeholder while this panel is up; hide it otherwise.
  useEffect(() => {
    if (!showing) {
      if (created) void invoke('browser_visible', { visible: false })
      return
    }
    if (!created) {
      open(url)
    } else {
      void invoke('browser_bounds', { bounds: bounds() }).then(() => invoke('browser_visible', { visible: true }))
    }
    // Keep it aligned: the placeholder moves when the window, the panel or the sidebar changes.
    let last = ''
    const sync = () => {
      const b = bounds()
      const key = JSON.stringify(b)
      if (b && key !== last && created) {
        last = key
        void invoke('browser_bounds', { bounds: b })
      }
    }
    const ro = new ResizeObserver(sync)
    if (host.current) ro.observe(host.current)
    const t = setInterval(sync, 400)
    window.addEventListener('resize', sync)
    return () => {
      ro.disconnect()
      clearInterval(t)
      window.removeEventListener('resize', sync)
      if (created) void invoke('browser_visible', { visible: false })
    }
    // open/url: only the first time it shows; later navigation goes through `go`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showing])

  const go = (input: string) => {
    const target = toUrl(input)
    if (!target) return
    setAddress(target)
    setUrl(target)
    setError(null)
    // The first address shows the panel (the effect opens it); after that, open directly.
    if (created || url) open(target)
  }

  const btn = 'rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40'
  return (
    <div className="flex h-full flex-col">
      <form
        className="flex items-center gap-1 border-b px-2 py-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          go(address)
        }}
      >
        <button
          type="button"
          className={btn}
          disabled={!created}
          onClick={() => void invoke('browser_go', { action: 'back' })}
          title="Back"
        >
          <ArrowLeft className="size-4" />
        </button>
        <button
          type="button"
          className={btn}
          disabled={!created}
          onClick={() => void invoke('browser_go', { action: 'forward' })}
          title="Forward"
        >
          <ArrowRight className="size-4" />
        </button>
        <button
          type="button"
          className={btn}
          disabled={!created}
          onClick={() => void invoke('browser_go', { action: 'reload' })}
          title="Reload"
        >
          {loading ? <Loader2 className="size-4 animate-spin" /> : <RotateCw className="size-4" />}
        </button>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onFocus={(e) => e.target.select()}
          placeholder="Address or search, e.g. localhost:5173"
          className="h-8 min-w-0 flex-1 rounded-md border bg-muted/40 px-2.5 text-sm outline-none focus:border-foreground/30 focus:bg-background"
          spellCheck={false}
        />
        <button
          type="button"
          className={btn}
          disabled={!url}
          onClick={() => url && void openExternal(url)}
          title="Open in your browser"
        >
          <ExternalLink className="size-4" />
        </button>
      </form>
      {error && <p className="border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">{error}</p>}
      <div ref={host} className="relative flex-1 min-h-0 bg-muted/20">
        {!url && (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
            <Globe className="size-8 opacity-40" />
            <p>Open your app or any page here: type an address above.</p>
            <div className="flex flex-wrap justify-center gap-2">
              {['localhost:3000', 'localhost:5173', 'localhost:8000'].map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => go(u)}
                  className="rounded-full border px-3 py-1 text-xs hover:bg-muted"
                >
                  {u}
                </button>
              ))}
            </div>
          </div>
        )}
        {url && dialogOpen && (
          <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
            Hidden while a dialog is open.
          </p>
        )}
      </div>
    </div>
  )
}
