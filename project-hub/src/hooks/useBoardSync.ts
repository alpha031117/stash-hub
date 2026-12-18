import { useEffect, useRef } from 'react'
import { renderBoard } from '../../claude-skill/stash/scripts/board.mjs'
import { useTasks } from '@/hooks/useTasks'
import { memoryAvailable, writeBoard, type PmProject } from '@/hooks/useProjectMemory'

/**
 * Keep the "Board" section of the project's progress.md in step with its tasks
 * while the project page is open, so Claude sessions (on any account) see the
 * board without a StashHub sign-in. Uses the same renderer as the stash CLI.
 */
export function useBoardSync(project: PmProject | null | undefined) {
  const { data: tasks } = useTasks(project?.id ?? '')
  const last = useRef<string | null>(null)

  useEffect(() => {
    if (!memoryAvailable || !project || !tasks) return
    const board = renderBoard(tasks)
    const key = `${project.id}\n${board}`
    if (key === last.current) return
    // Debounced: dragging cards changes tasks several times in a row.
    const t = window.setTimeout(() => {
      writeBoard(project, board)
        .then(() => {
          last.current = key
        })
        .catch(() => {
          // not fatal: the CLI rewrites the board too
        })
    }, 1500)
    return () => window.clearTimeout(t)
  }, [project, tasks])
}
