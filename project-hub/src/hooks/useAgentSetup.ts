import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { createClient } from '@supabase/supabase-js'

// Settings → Claude agent setup. Rust side: src-tauri/src/agent_setup.rs.

export type AgentSetupStatus = {
  claudeInstalled: boolean
  skillInstalled: boolean
  hooksInstalled: boolean
  cliSignedIn: boolean
  cliEmail: string | null
  githubMcp: boolean
}

const KEY = ['agent-setup']

export function useAgentSetupStatus() {
  return useQuery({
    queryKey: KEY,
    enabled: isTauri(),
    queryFn: () => invoke<AgentSetupStatus>('agent_setup_status'),
    staleTime: 30_000,
    // The user may finish a step in a terminal, then come back.
    refetchOnWindowFocus: true,
  })
}

/**
 * Sign the stash CLI in with its *own* Supabase session. A separate,
 * non-persisted client is used so the app's session (and its refresh token) is
 * untouched: sharing one refresh token would make each side revoke the other's.
 */
export function useSignInCli() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ email, password }: { email: string; password: string }) => {
      const url = import.meta.env.VITE_SUPABASE_URL as string
      const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string
      const client = createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false, storageKey: 'stashhub-cli-signin' },
      })
      const { data, error } = await client.auth.signInWithPassword({ email, password })
      if (error) throw error
      const s = data.session
      await invoke('agent_cli_save_session', {
        session: {
          url,
          anonKey,
          accessToken: s.access_token,
          refreshToken: s.refresh_token,
          expiresAt: s.expires_at ?? Math.floor(Date.now() / 1000) + (s.expires_in ?? 3600),
          userId: s.user.id,
          email: s.user.email ?? email,
        },
      })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}

/** Check a GitHub token and register GitHub's MCP server with Claude Code. Resolves to the GitHub login. */
export function useConnectGithubMcp() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ token, readOnly }: { token: string; readOnly: boolean }) =>
      invoke<string>('agent_github_mcp_setup', { token, readOnly, toolsets: null }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}
