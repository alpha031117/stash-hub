// Types for board.mjs, so the StashHub app can import it.

export type BoardTask = {
  id: string
  title: string
  status: string
  position?: number | null
  priority?: string | null
  completed_at?: string | null
  branch?: string | null
  pr_number?: number | null
  pr_state?: string | null
  blockers?: string | null
}

export const NOW_START: string
export const NOW_END: string
export const BOARD_START: string
export const BOARD_END: string
export function progressTemplate(name: string): string
export function setSection(text: string, start: string, end: string, body: string): string
export function getSection(text: string, start: string, end: string): string | null
export function renderBoard(tasks: BoardTask[]): string
