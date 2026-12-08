import { authedRoute, requiredParam } from '@/server/http'
import { assertCompanyAccess, fetchMeetings } from '@/server/google'

export const GET = authedRoute(async ({ supabase }, req) => {
  const companyId = requiredParam(req, 'companyId')
  await assertCompanyAccess(supabase, companyId)
  return fetchMeetings(companyId)
})
