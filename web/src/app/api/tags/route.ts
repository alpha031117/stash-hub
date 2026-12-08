import { authedRoute, requiredParam } from '@/server/http'
import { listTags } from '@/server/queries'

export const GET = authedRoute(({ supabase }, req) =>
  listTags(supabase, requiredParam(req, 'companyId')),
)
