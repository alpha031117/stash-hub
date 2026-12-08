import { authedRoute, requiredParam } from '@/server/http'
import { listTaskTagIds } from '@/server/queries'

export const GET = authedRoute(({ supabase }, req) =>
  listTaskTagIds(supabase, requiredParam(req, 'taskId')),
)
