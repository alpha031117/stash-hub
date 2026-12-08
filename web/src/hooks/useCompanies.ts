'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, unwrap } from '@/lib/api'
import { createCompany, deleteCompany, updateCompany } from '@/server/actions/data'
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
    mutationFn: (values: { name: string; color: string }) => unwrap(createCompany(values)),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}

export function useUpdateCompany() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: ({ id, ...values }: { id: string; name: string; color: string }) =>
      unwrap(updateCompany(id, values)),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}

export function useDeleteCompany() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: (id: string) => unwrap(deleteCompany(id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}
