// Desktop notification when a Claude chat finishes its turn (the user's request):
// "<chat name> replied", with the start of the reply. Clicking it brings StashHub
// forward on that chat (Rust `notify_reply` → `notification-open`). Skipped when
// that chat is already on screen in a focused window.

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { openSession, useSessions, type ChatItem, type ChatState, type ClaudeSession } from '@/lib/claudeSessions'
import { sessionLabel } from '@/lib/sessionGroups'

const BODY_MAX = 140

/** Chats whose turn just ended: busy before, idle now, and the turn closed with a result. */
export function finishedTurns(prev: Record<string, ChatState>, next: Record<string, ChatState>): string[] {
  return Object.entries(next)
    .filter(([id, c]) => prev[id]?.busy && !c.busy && c.items[c.items.length - 1]?.type === 'result')
    .map(([id]) => id)
}

/** The notification's title and text for a finished turn. */
export function replyNotice(session: ClaudeSession, items: ChatItem[]) {
  const name = sessionLabel(session, items)
  const last = items[items.length - 1]
  if (last?.type === 'result' && last.isError) {
    return { title: `${name} stopped with an error`, body: clip(last.text ?? 'The turn ended with an error.') }
  }
  // The reply's last text since the user's message.
  let body = ''
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.type === 'user') break
    if (it.type === 'text' && it.text.trim()) {
      body = it.text
      break
    }
  }
  return { title: `${name} replied`, body: body ? clip(body) : 'Claude finished its turn.' }
}

function clip(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > BODY_MAX ? `${flat.slice(0, BODY_MAX - 1).trimEnd()}…` : flat
}

/** Watches every chat; returns a stop function. `show` brings the Claude page up. */
export function startReplyNotifier(show: () => void): () => void {
  const unsubscribe = useSessions.subscribe((state, prev) => {
    if (state.chats === prev.chats) return
    for (const id of finishedTurns(prev.chats, state.chats)) {
      const onScreen = document.hasFocus() && window.location.pathname === '/claude' && state.activeId === id
      const session = state.sessions.find((s) => s.id === id)
      if (onScreen || !session) continue
      const { title, body } = replyNotice(session, state.chats[id].items)
      invoke('notify_reply', { title, body, sessionId: id }).catch((e) => console.warn('notification', e))
    }
  })
  const unlisten = listen<{ sessionId: string }>('notification-open', (e) => {
    if (!useSessions.getState().sessions.some((s) => s.id === e.payload.sessionId)) return
    openSession(e.payload.sessionId)
    show()
  })
  return () => {
    unsubscribe()
    void unlisten.then((f) => f())
  }
}
