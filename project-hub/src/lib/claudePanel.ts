import { listen } from '@tauri-apps/api/event'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// The Claude page's right panel: workspace files, the built-in browser and a
// terminal (a shell in the session's project folder), like the user's reference.

export type PanelTool = 'files' | 'browser' | 'terminal' | 'changes'

type Panel = {
  open: boolean
  /** The tool shown; null = the launcher. */
  tool: PanelTool | null
  width: number
  /** The browser's last address. */
  url: string
  /** The file edit the Changes tab shows: a chat's tool item. */
  change: { sessionId: string; key: string } | null
  show: (tool: PanelTool | null) => void
  showChange: (sessionId: string, key: string) => void
  setOpen: (open: boolean) => void
  setWidth: (w: number) => void
  setUrl: (url: string) => void
}

export const usePanel = create<Panel>()(
  persist(
    (set) => ({
      open: false,
      tool: null,
      width: 520,
      url: '',
      change: null,
      show: (tool) => set({ open: true, tool }),
      showChange: (sessionId, key) => set({ open: true, tool: 'changes', change: { sessionId, key } }),
      setOpen: (open) => set({ open }),
      setWidth: (width) => set({ width }),
      setUrl: (url) => set({ url }),
    }),
    { name: 'stashhub-claude-panel', version: 1 },
  ),
)

/** What the address bar turns into a URL: localhost → http, a domain → https, else a search. */
export function toUrl(input: string): string {
  const t = input.trim()
  if (!t) return ''
  if (/^https?:\/\//i.test(t)) return t
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(t) || /^:\d+/.test(t))
    return `http://${t.startsWith(':') ? `localhost${t}` : t}`
  if (/^[^\s]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(t)) return `https://${t}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`
}

/** The tools the launcher and shortcuts open (Changes opens by itself when Claude edits a file). */
export type LaunchTool = Exclude<PanelTool, 'changes'>

export const SHORTCUTS: Record<LaunchTool, { label: string; keys: string; match: (e: KeyboardEvent) => boolean }> = {
  files: {
    label: 'Open workspace files',
    keys: 'Ctrl Alt E',
    match: (e) => e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'e',
  },
  browser: {
    label: 'Open built-in browser',
    keys: 'Ctrl T',
    match: (e) => e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 't',
  },
  terminal: {
    label: 'Open terminal',
    keys: 'Ctrl Shift J',
    match: (e) => e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j',
  },
}

/**
 * Claude's browser tools (browser_mcp.rs) ask for the Browser tab, so the user
 * sees what Claude does there; `url` is set when the webview doesn't exist yet
 * and the panel should open it. `goToClaude` brings up the Claude page, where
 * the panel lives. Mounted once in App.tsx.
 */
export function startBrowserBridge(goToClaude: () => void) {
  const un = listen<{ url: string | null }>('browser-show', (e) => {
    const panel = usePanel.getState()
    if (e.payload.url) panel.setUrl(e.payload.url)
    if (!panel.open || panel.tool !== 'browser') panel.show('browser')
    goToClaude()
  })
  return () => void un.then((f) => f())
}
