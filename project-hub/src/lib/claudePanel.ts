import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// The Claude page's right panel: workspace files, the built-in browser and a
// terminal (a shell in the session's project folder), like the user's reference.

export type PanelTool = 'files' | 'browser' | 'terminal'

type Panel = {
  open: boolean
  /** The tool shown; null = the launcher. */
  tool: PanelTool | null
  width: number
  /** The browser's last address. */
  url: string
  show: (tool: PanelTool | null) => void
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
      show: (tool) => set({ open: true, tool }),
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

export const SHORTCUTS: Record<PanelTool, { label: string; keys: string; match: (e: KeyboardEvent) => boolean }> = {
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
