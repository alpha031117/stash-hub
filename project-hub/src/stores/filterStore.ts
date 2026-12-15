import { create } from 'zustand'
import type { TaskPriority } from '@/hooks/useTasks'

type FilterState = {
  search: string
  priorities: TaskPriority[]
  tagIds: string[]
  /** Git branch the tasks are worked on (set by the stash CLI). */
  branch: string | null
  setSearch: (s: string) => void
  togglePriority: (p: TaskPriority) => void
  toggleTag: (id: string) => void
  setBranch: (branch: string | null) => void
  reset: () => void
}

export const useFilterStore = create<FilterState>((set) => ({
  search: '',
  priorities: [],
  tagIds: [],
  branch: null,
  setSearch: (search) => set({ search }),
  togglePriority: (p) =>
    set((s) => ({
      priorities: s.priorities.includes(p)
        ? s.priorities.filter((x) => x !== p)
        : [...s.priorities, p],
    })),
  toggleTag: (id) =>
    set((s) => ({
      tagIds: s.tagIds.includes(id)
        ? s.tagIds.filter((x) => x !== id)
        : [...s.tagIds, id],
    })),
  setBranch: (branch) => set({ branch }),
  reset: () => set({ search: '', priorities: [], tagIds: [], branch: null }),
}))
