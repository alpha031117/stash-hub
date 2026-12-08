'use client'

import { useCallback, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, unwrap } from '@/lib/api'
import { googleDisconnect } from '@/server/actions/google'
import { useUiStore } from '@/stores/uiStore'
import type { Meeting } from '@/lib/types'

export type { Meeting } from '@/lib/types'

const connectedKey = (companyId: string) => ['google-connected', companyId]
const meetingsKey = (companyId: string) => ['google-meetings', companyId]

export function useGoogleConnected() {
  const companyId = useUiStore((s) => s.activeCompanyId)

  return useQuery({
    queryKey: connectedKey(companyId ?? ''),
    enabled: !!companyId,
    queryFn: () => apiGet<boolean>('/api/google/status', { companyId }),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  })
}

export function useGoogleMeetings(enabled: boolean) {
  const companyId = useUiStore((s) => s.activeCompanyId)

  return useQuery({
    queryKey: meetingsKey(companyId ?? ''),
    enabled: enabled && !!companyId,
    queryFn: () => apiGet<Meeting[]>('/api/google/meetings', { companyId }),
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnMount: 'always',
  })
}

/** Whether GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are configured on the server. */
export function useGoogleConfigured() {
  return useQuery({
    queryKey: ['google-config'],
    queryFn: () => apiGet<{ configured: boolean }>('/api/google/config'),
    staleTime: Infinity,
  })
}

/**
 * Starts the OAuth flow by navigating to /api/google/connect; Google redirects
 * back to /api/google/callback, which lands on /settings with ?google=connected
 * or ?google_error=… — picked up here on return. Callers must sit inside a
 * <Suspense> boundary (useSearchParams).
 */
export function useGoogleConnect() {
  const qc = useQueryClient()
  const companyId = useUiStore((s) => s.activeCompanyId)
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [isConnecting, setIsConnecting] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  // Error from the OAuth round-trip, kept until the user tries again.
  const [returnError] = useState(() => searchParams.get('google_error'))
  const error = localError ?? returnError

  const returnedConnected = searchParams.get('google') === 'connected'
  const hasOAuthParams = returnedConnected || searchParams.has('google_error')
  useEffect(() => {
    if (!hasOAuthParams) return
    if (returnedConnected) qc.invalidateQueries({ queryKey: ['google-connected'] })
    router.replace(pathname, { scroll: false })
  }, [hasOAuthParams, returnedConnected, qc, router, pathname])

  const connect = useCallback(() => {
    if (!companyId) {
      setLocalError('Select a company first')
      return
    }
    setIsConnecting(true)
    setLocalError(null)
    window.location.href = `/api/google/connect?companyId=${encodeURIComponent(companyId)}`
  }, [companyId])

  return { connect, isConnecting, error }
}

export function useGoogleDisconnect() {
  const qc = useQueryClient()
  const companyId = useUiStore((s) => s.activeCompanyId)

  return useMutation({
    mutationFn: () => unwrap(googleDisconnect(companyId!)),
    onSuccess: () => {
      if (!companyId) return
      qc.setQueryData(connectedKey(companyId), false)
      qc.removeQueries({ queryKey: meetingsKey(companyId) })
    },
  })
}
