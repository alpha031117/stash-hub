'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, apiSend } from '@/lib/api'
import type { Company } from '@/lib/types'

export type { Company } from '@/lib/types'

const QUERY_KEY = ['companies']

export function useCompanies() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => apiGet<Company[]>('/api/companies'),
  })
}

export function useCreateCompany() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: (values: { name: string; color: string }) => apiSend<Company>('POST', '/api/companies', values),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}

export function useUpdateCompany() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: ({ id, ...values }: { id: string; name: string; color: string }) =>
      apiSend<Company>('PATCH', `/api/companies/${id}`, values),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}

export function useDeleteCompany() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/api/companies/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}
