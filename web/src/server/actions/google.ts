'use server'

import { runAction } from '@/server/action'
import { assertCompanyAccess, disconnect } from '@/server/google'

export async function googleDisconnect(companyId: string) {
  return runAction(async ({ supabase }) => {
    await assertCompanyAccess(supabase, companyId)
    await disconnect(companyId)
  })
}
