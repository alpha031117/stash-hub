import { authedRoute, requiredParam } from '@/server/http'
import { listProjects } from '@/server/queries'

export const GET = authedRoute(({ supabase }, req) =>
  listProjects(supabase, requiredParam(req, 'companyId')),
)
