import { create } from 'zustand'

/**
 * A spot in the app sidebar, under the menu, that a page can fill (with a
 * portal): the Claude page puts its accounts and sessions there when its own
 * column is folded.
 */
export const useSidebarSlot = create<{ el: HTMLElement | null; setEl: (el: HTMLElement | null) => void }>((set) => ({
  el: null,
  setEl: (el) => set({ el }),
}))
