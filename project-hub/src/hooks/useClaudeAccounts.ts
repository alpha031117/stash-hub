import { invoke, isTauri } from '@tauri-apps/api/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

// Claude accounts (claude_accounts.rs): the main account is Claude Code's
// default config folder; each extra account has its own folder under
// ~/.stashhub/claude-accounts/. Sign-in happens in a StashHub terminal
// (`claude auth login`), never through StashHub itself.

export const claudeAvailable = isTauri()

export type AuthStatus = {
  loggedIn: boolean
  email: string | null
  orgName: string | null
  subscriptionType: string | null
  authMethod: string | null
}

export type ClaudeAccount = {
  id: string
  label: string
  configDir: string
  /** The user's main account: new sessions use it. */
  isMain: boolean
  /** Uses Claude Code's own ~/.claude: the account plain `claude` uses outside StashHub. */
  usesDefaultConfig: boolean
  status: AuthStatus | null
  error: string | null
  skillInstalled: boolean
}

const KEY = ['claude-accounts']

export function useClaudeAccounts() {
  return useQuery({
    queryKey: KEY,
    enabled: claudeAvailable,
    queryFn: () => invoke<ClaudeAccount[]>('ca_list'),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  })
}

function useAccountMutation<T, R = unknown>(fn: (arg: T) => Promise<R>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}

export const useAddClaudeAccount = () =>
  useAccountMutation((label: string) => invoke<{ id: string; label: string }>('ca_add', { label }))

export const useRenameClaudeAccount = () =>
  useAccountMutation(({ id, label }: { id: string; label: string }) => invoke('ca_rename', { id, label }))

/** Stops listing the account; returns its config folder, which stays on disk. */
export const useRemoveClaudeAccount = () => useAccountMutation((id: string) => invoke<string>('ca_remove', { id }))

export const useSetMainClaudeAccount = () => useAccountMutation((id: string) => invoke('ca_set_main', { id }))

/** The main account first, then the rest in the order they were added. */
export function mainFirst(list: ClaudeAccount[] | undefined): ClaudeAccount[] {
  return [...(list ?? [])].sort((a, b) => Number(b.isMain) - Number(a.isMain))
}

export const useSignOutClaudeAccount = () => useAccountMutation((id: string) => invoke('ca_logout', { id }))

/** "Team · Org name" / "Not signed in" */
export function accountSummary(a: ClaudeAccount): string {
  if (a.error) return a.error
  if (!a.status?.loggedIn) return 'Not signed in'
  const plan = a.status.subscriptionType
    ? a.status.subscriptionType[0].toUpperCase() + a.status.subscriptionType.slice(1)
    : null
  return [a.status.email, plan].filter(Boolean).join(' · ')
}
